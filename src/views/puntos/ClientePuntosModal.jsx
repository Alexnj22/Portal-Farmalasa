/**
 * Todo lo de un cliente en el programa de puntos.
 *
 * Reemplaza al panel «Puntos» de la ficha del cliente (pedido del usuario,
 * 2026-09-25: «en clientes lo quitamos, mejor que esté aquí»). Y lleva a editar
 * la ficha sin salir de la vista: abre el MISMO modal que usa Clientes
 * (`openModal('editCliente')`), no una copia.
 *
 * ── El rediseño del mismo día («más moderno, más interactivo») ─────────────
 * Tres lecturas, de lo general a lo particular:
 *
 *   1. el saldo y en qué se fue lo acumulado — una barra que reparte lo ganado
 *      entre disponible, canjeado y vencido, con su leyenda;
 *   2. la historia por mes — una gráfica que es además un CONTROL: tocar un mes
 *      deja sólo sus movimientos;
 *   3. los movimientos agrupados por mes, filtrables por tipo, cada uno con su
 *      sala por nombre y su valor en dólares.
 *
 * Todo sale de UNA lectura (`puntos_panel_cliente`); la historia por mes, la
 * composición y los grupos se derivan acá de los movimientos, así que no pueden
 * contradecir a la lista que se ve debajo.
 */
import React, { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import {
    Star, Pencil, TrendingUp, Gift, Undo2, CalendarX, Wrench, Wallet, History, CalendarClock, IdCard, Phone,
    ShoppingBag, X, KeyRound, BarChart3, Receipt, Cake, SlidersHorizontal, ArrowLeftRight, Merge, Eye,
} from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import SegmentedControl from '../../components/common/SegmentedControl';
import SearchInput from '../../components/common/SearchInput';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import PortalInput from '../../components/common/PortalInput';
import AvisoDeFalta from '../../components/common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import LiquidSelect from '../../components/common/LiquidSelect';
import { LoadingState } from '../../components/common/StateViews';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { fechaNumerica, fechaTexto } from '@nucleo/utils/fecha';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { fetchPuntosCliente, ajustarPuntos, fetchPromocionesDePuntos, regalarPromocionDePuntos, fetchUnionesDeCuenta, fetchObservacionDeCliente, cerrarObservacion, fetchTipoDePersona, guardarTipoDePersona } from '@nucleo/data/puntos';
import { claveDeMovimiento, detalleDeMovimiento, montoDeVenta, rotuloDeMovimiento, valeTexto, MOTIVOS_DE_AJUSTE_PUNTOS } from '@nucleo/utils/puntosTexto';
import { FILTROS_DE_MOVIMIENTO, mesesDeCuenta, movimientoPasaFiltro, repartoDeCuenta } from '@nucleo/utils/puntosCuenta';
import CodigoDeAcceso from './CodigoDeAcceso';
import VentaDelAviso from './VentaDelAviso';
import UnirCuentas, { AvisoDeUniones } from './UnirCuentas';

import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import PuntoDeEstado from '../../components/common/PuntoDeEstado';
// `recharts` viaja en su chunk: el modal se abre sin esperarlo.
const GraficaCliente = lazy(() => import('./GraficasPuntos').then((m) => ({ default: m.GraficaCliente })));

const pts = (n) => formatQty(Number(n) || 0);
// 100 puntos = US$1.00 (cláusula 4 del reglamento).
const dolares = (n) => formatMoney((Number(n) || 0) / 100);

// Cada tipo de movimiento con su ícono (el rótulo: `ROTULO_MOVIMIENTO`, núcleo). El color va en la BURBUJA del ícono;
// el texto y el número quedan en tinta normal (DESIGN: el texto no lleva el
// color de la serie).
const TIPO = {
    compra:      { icono: ShoppingBag, burbuja: 'bg-success/10 text-success-text' },
    cumpleanos:  { icono: Cake,        burbuja: 'bg-brand/10 text-brand-text' },
    ajuste:      { icono: Wrench,      burbuja: 'bg-surface-card-hover text-content-3' },
    saldo_favor: { icono: Wallet,      burbuja: 'bg-success/10 text-success-text' },
    canje:       { icono: Gift,        burbuja: 'bg-warning/10 text-warning-text' },
    // La factura del canje se anuló y los puntos volvieron (2026-09-28).
    canje_devuelto: { icono: Undo2,    burbuja: 'bg-success/10 text-success-text' },
    anulacion:   { icono: Undo2,       burbuja: 'bg-danger/10 text-danger-text' },
    vencimiento: { icono: CalendarX,   burbuja: 'bg-surface-card-hover text-content-3' },
    // La compra se pasó a otro cliente con una solicitud aprobada (2026-10-01).
    cambio_cliente: { icono: ArrowLeftRight, burbuja: 'bg-danger/10 text-danger-text' },
};
const FILTROS = FILTROS_DE_MOVIMIENTO;
const DE_A = 40;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
    'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (clave) => {
    const [a, m] = clave.split('-').map(Number);
    return `${MESES[m - 1]} ${a}`;
};

/**
 * Lo que ya pasó: si esta cuenta se unió a otra (entonces no se le dan ni
 * quitan puntos acá: todo cae en la otra) o si recibió otras. Devuelve
 * `fusionadaEn` para que el modal oculte el ajuste en una cuenta que ya no lleva saldo.
 */
function useUnionesDeCuenta(customerId, version) {
    const [uniones, setUniones] = useState([]);
    useEffect(() => {
        let vivo = true;
        fetchUnionesDeCuenta(customerId)
            .then((u) => { if (vivo) setUniones(u); })
            .catch((e) => console.warn('[puntos] uniones', e?.message));
        return () => { vivo = false; };
    }, [customerId, version]);
    const fusionadaEn = uniones.find((u) => u.origen === customerId) ?? null;
    const recibidas = uniones.filter((u) => u.destino === customerId);
    return { fusionadaEn, recibidas };
}

// `aviso` (opcional): se abrió desde la pestaña Avisos, y la venta del aviso va
// arriba del perfil — `{ fila, rotulo, variante, puntosTexto }`.
export default function ClientePuntosModal({ open, customerId, puedeEditarFicha, puedeAjustar, enPortal, onEditar, onClose, aviso = null }) {
    if (!customerId) return null;
    return (
        <LiquidModal open={open} onClose={onClose} maxWidth="max-w-4xl" ariaLabel="Puntos del cliente">
            <Cuerpo key={customerId} customerId={customerId} puedeEditarFicha={puedeEditarFicha}
                puedeAjustar={puedeAjustar} enPortal={enPortal}
                onEditar={onEditar} onClose={onClose} aviso={aviso} />
        </LiquidModal>
    );
}

function Cuerpo({ customerId, puedeEditarFicha, puedeAjustar, enPortal, onEditar, onClose, aviso }) {
    const showToast = useToastStore((s) => s.showToast);
    const [datos, setDatos] = useState(null);
    const [cargando, setCargando] = useState(true);
    const [mostrar, setMostrar] = useState(DE_A);
    const [filtro, setFiltro] = useState('todos');
    const [mesElegido, setMesElegido] = useState(null);
    const [busqueda, setBusqueda] = useState('');
    const [unidad, setUnidad] = useState('puntos');
    // Sube después de un ajuste: se relee el estado de cuenta entero, así el
    // saldo que se ve es el que la base dice, no una suma hecha acá.
    const [version, setVersion] = useState(0);
    // Qué acción sobre el saldo está abierta: una a la vez, debajo de la tarjeta.
    const [accion, setAccion] = useState(null);
    const alternar = (a) => setAccion((x) => (x === a ? null : a));
    const hecho = () => { setAccion(null); setVersion((v) => v + 1); };
    // Si esta cuenta se unió a otra, o reunió otras (2026-10-15).
    const { fusionadaEn, recibidas } = useUnionesDeCuenta(customerId, version);
    // Las promociones de puntos que se pueden dar hoy (2026-11-30). Sin
    // permiso o sin promoción vigente, la lista viene vacía y no hay botón.
    const [promociones, setPromociones] = useState([]);
    useEffect(() => {
        if (!puedeAjustar || !enPortal) { setPromociones([]); return undefined; }
        let vivo = true;
        fetchPromocionesDePuntos(customerId).then((r) => { if (vivo) setPromociones(r); });
        return () => { vivo = false; };
    }, [customerId, puedeAjustar, enPortal, version]);

    useEffect(() => {
        let vivo = true;
        (async () => {
            try {
                const d = await fetchPuntosCliente(customerId);
                if (vivo) setDatos(d);
            } catch (e) {
                if (vivo) showToast('No se pudo cargar', mensajeAmigable(e), 'error');
            } finally {
                if (vivo) setCargando(false);
            }
        })();
        return () => { vivo = false; };
    }, [customerId, showToast, version]);

    const cliente = datos?.cliente;
    const cuenta = datos?.cuenta;
    const salas = useMemo(() => datos?.salas ?? {}, [datos]);
    const sala = (codigo) => (codigo ? salas[codigo] ?? codigo : null);
    const movimientos = useMemo(() => cuenta?.movimientos ?? [], [cuenta]);
    const vencimientos = cuenta?.vencimientos ?? [];
    const proximo = vencimientos[0] ?? null;

    // En qué se fue lo acumulado. Se cuenta desde los movimientos y no desde
    // `usados`, que suma canjes y vencimientos en un solo número.
    const reparto = useMemo(() => repartoDeCuenta(movimientos), [movimientos]);

    // La historia por mes, con el saldo al cierre de cada uno. El saldo se
    // reconstruye HACIA ATRÁS desde el de hoy: es el único dato firme, y así el
    // último mes cierra exactamente en lo que dice la tarjeta de arriba.
    const meses = useMemo(() => mesesDeCuenta(movimientos, cuenta?.saldo, 18), [movimientos, cuenta]);

    // El documento y quién, por movimiento (`puntos_panel_cliente.detalle`).
    // Un canje devuelto comparte los datos de su canje.
    const detalle = useMemo(() => datos?.detalle ?? {}, [datos]);
    const infoDe = useCallback((m) => detalle[claveDeMovimiento(m)] ?? {},
        [detalle]);

    const filtrados = useMemo(() => {
        const q = busqueda.trim();
        return movimientos.filter((m) => {
            const p = Number(m.puntos) || 0;
            if (!movimientoPasaFiltro(m, filtro, mesElegido)) return false;
            if (!q) return true;
            // Por documento, número de movimiento, quién, sala o motivo.
            const i = infoDe(m);
            return tokenMatch(q, i.documento, String(m.id), i.quien, salas[m.sucursal] ?? m.sucursal,
                m.motivo, String(Math.abs(p)));
        });
    }, [movimientos, filtro, mesElegido, busqueda, infoDe, salas]);

    // Agrupados por mes, sobre la tanda visible.
    const grupos = useMemo(() => {
        const out = [];
        for (const m of filtrados.slice(0, mostrar)) {
            const clave = String(m.fecha).slice(0, 7);
            let g = out[out.length - 1];
            if (!g || g.clave !== clave) { g = { clave, filas: [], entra: 0, sale: 0 }; out.push(g); }
            g.filas.push(m);
            const p = Number(m.puntos) || 0;
            if (p > 0) g.entra += p; else g.sale += -p;
        }
        return out;
    }, [filtrados, mostrar]);

    const cambiarFiltro = (v) => { setFiltro(v); setMostrar(DE_A); };
    const elegirMes = (m) => { setMesElegido(m); setMostrar(DE_A); };
    const ultimaCompra = movimientos.find((m) => m.tipo === 'compra');

    return (
        <>
            {/* Compacto a propósito: el encabezado queda fijo, y en el teléfono
                el nombre en tres renglones se comía un tercio de la pantalla.
                El botón, a su lado, sólo con el ícono en el teléfono. */}
            <LiquidModal.Header compacto icono={Star} tono="brand" onClose={onClose}
                titulo={cliente?.nombre ?? 'Cliente'}
                subtitulo={
                    <span className="inline-flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><IdCard size={12} />{cliente?.dui || 'Sin DUI'}</span>
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Phone size={12} />{cliente?.telefono || 'Sin teléfono'}</span>
                    </span>
                }
                acciones={cliente && (
                    <>
                        {/* El `hidden` va en un envoltorio: puesto en el botón,
                            su propio `inline-flex` le ganaba y salían los dos. */}
                        <span className="hidden sm:block shrink-0">
                            <Button variant="secondary" size="sm" icon={Pencil} onClick={() => onEditar(cliente)}>
                                {puedeEditarFicha ? 'Editar cliente' : 'Ver cliente'}
                            </Button>
                        </span>
                        <span className="sm:hidden shrink-0">
                            <Button variant="secondary" size="sm" icon={Pencil} iconOnly onClick={() => onEditar(cliente)}
                                title={puedeEditarFicha ? 'Editar cliente' : 'Ver cliente'}
                                aria-label={puedeEditarFicha ? 'Editar cliente' : 'Ver cliente'} />
                        </span>
                    </>
                )} />

            <LiquidModal.Body>
                {cargando ? <LoadingState label="Buscando los puntos del cliente…" /> : !cliente ? (
                    <Notice variant="warning" bloque>No se encontró el cliente.</Notice>
                ) : (
                    <div className="flex flex-col gap-5">
                        {aviso && (
                            <VentaDelAviso aviso={aviso.fila} rotulo={aviso.rotulo}
                                variante={aviso.variante} puntosTexto={aviso.puntosTexto} />
                        )}
                        {!cliente.acumula && (
                            <Notice variant="info" bloque>
                                Este cliente es de un convenio. Sus compras no acumulan puntos.
                            </Notice>
                        )}
                        <AvisoDeUniones fusionadaEn={fusionadaEn} recibidas={recibidas} />
                        <ObservacionDelCliente customerId={cliente.id} nombre={cliente.nombre}
                            sala={sala} puedeCerrar={puedeAjustar} version={version} onHecho={hecho} />
                        <TipoDePersona customerId={cliente.id} nombre={cliente.nombre} puedeCambiar={puedeAjustar} />

                        {/* ── 1 · El saldo, y en qué se fue lo acumulado ─────
                            Una sola tarjeta: el saldo manda y los cuatro datos lo
                            acompañan. Eran cinco tarjetas —casi dos pantallas en
                            el teléfono— para seis números. */}
                        <div data-surface="card" className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-[1.1fr_1fr] gap-5 min-w-0">
                            <div className="flex flex-col gap-4 min-w-0">
                                <div>
                                    <p className="text-caption font-bold text-content-3">Puede canjear hoy</p>
                                    <p className="text-4xl sm:text-5xl font-black tabular-nums text-content leading-none mt-2">
                                        {pts(cuenta?.saldo)}
                                    </p>
                                    <p className="text-body-sm text-content-2 mt-2">
                                        Hasta <span className="font-black tabular-nums">{dolares(cuenta?.saldo)}</span> de descuento.
                                    </p>
                                </div>
                                <div className="flex flex-col gap-2">
                                    <p className="text-caption font-bold text-content-3">
                                        Qué pasó con los {pts(cuenta?.ganados)} que ha ganado
                                    </p>
                                    <Reparto ganados={Number(cuenta?.ganados) || 0} saldo={Number(cuenta?.saldo) || 0} {...reparto} />
                                </div>
                            </div>
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 content-center md:border-l md:border-divider md:pl-5">
                                {/* Historial, no saldo: «Acumulados 7,003 · $70.03» al lado del
                                    disponible se leía como lo que se puede canjear (2026-10-15).
                                    Por eso sin dólares en lo ganado: el dinero sólo va en el saldo. */}
                                <Dato icono={TrendingUp} rotulo="Ganados en total"
                                    valor={pts(cuenta?.ganados)} sub="historial, no es saldo" />
                                <Dato icono={Gift} rotulo="Ya canjeados"
                                    valor={pts(reparto.canjeado)} sub={`${dolares(reparto.canjeado)} descontados`} />
                                <Dato icono={CalendarClock} rotulo="Próximo vencimiento"
                                    valor={proximo ? pts(proximo.puntos) : '—'}
                                    sub={proximo ? fechaTexto(proximo.vence_el, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Nada por vencer'} />
                                <Dato icono={Receipt} rotulo="Última compra"
                                    valor={ultimaCompra ? fechaTexto(ultimaCompra.fecha, { day: 'numeric', month: 'short' }) : '—'}
                                    sub={ultimaCompra ? (sala(ultimaCompra.sucursal) ?? '') : 'Sin compras'} />
                            </dl>
                            {/* Las acciones sobre el saldo viven con el saldo, en una fila al pie
                                de la tarjeta (2026-10-15:
                                sueltas debajo del acceso se veían «mal y mal ubicadas»).
                                Una cuenta unida a otra ya no lleva saldo: se ajusta y se
                                une desde esa. */}
                            {puedeAjustar && !fusionadaEn && (enPortal ? (
                                <div className="md:col-span-2 flex flex-wrap gap-2 pt-4 border-t border-divider">
                                    <Button size="sm" icon={SlidersHorizontal}
                                        variant={accion === 'ajustar' ? 'primary' : 'secondary'}
                                        aria-pressed={accion === 'ajustar'} onClick={() => alternar('ajustar')}>
                                        Dar o quitar puntos
                                    </Button>
                                    <Button size="sm" icon={Merge}
                                        variant={accion === 'unir' ? 'primary' : 'secondary'}
                                        aria-pressed={accion === 'unir'} onClick={() => alternar('unir')}>
                                        Unir con otra cuenta
                                    </Button>
                                    {promociones.map((p) => (p.recibido_el ? (
                                        <span key={p.clave} className="inline-flex items-center gap-1.5 text-caption text-content-3 min-h-[var(--tap-min)]">
                                            <Gift size={14} className="shrink-0" />
                                            {`Ya recibió el ${p.nombre.toLowerCase()} (${fechaTexto(p.recibido_el, { day: 'numeric', month: 'short' })})`}
                                        </span>
                                    ) : (
                                        <Button key={p.clave} size="sm" icon={Gift}
                                            variant={accion === `regalo:${p.clave}` ? 'primary' : 'secondary'}
                                            aria-pressed={accion === `regalo:${p.clave}`} onClick={() => alternar(`regalo:${p.clave}`)}>
                                            {`Regalar ${pts(p.puntos)} puntos`}
                                        </Button>
                                    )))}
                                </div>
                            ) : (
                                <p className="md:col-span-2 text-caption text-content-3 flex items-center gap-2 pt-4 border-t border-divider">
                                    <SlidersHorizontal size={14} className="shrink-0" />
                                    Dar o quitar puntos se habilita cuando el programa pasa al portal.
                                </p>
                            ))}
                        </div>

                        {accion === 'ajustar' && (
                            <AjustarPuntos customerId={cliente.id} nombre={cliente.nombre}
                                saldo={Number(cuenta?.saldo) || 0}
                                onCerrar={() => setAccion(null)} onHecho={hecho} />
                        )}
                        {promociones.filter((p) => accion === `regalo:${p.clave}` && !p.recibido_el).map((p) => (
                            <RegalarPromocion key={p.clave} customerId={cliente.id} nombre={cliente.nombre}
                                promocion={p} saldo={Number(cuenta?.saldo) || 0}
                                onCerrar={() => setAccion(null)} onHecho={hecho} />
                        ))}
                        {accion === 'unir' && (
                            <UnirCuentas customerId={cliente.id} nombre={cliente.nombre}
                                onCerrar={() => setAccion(null)} onHecho={hecho} />
                        )}

                        {/* El acceso sube, justo debajo del saldo (pedido del usuario,
                            2026-09-28): es lo que se usa con el cliente enfrente —
                            «¿cuánto tengo?, mándamelo»—, no un dato del fondo. */}
                        <CodigoDeAcceso customerId={cliente.id} nombre={cliente.nombre || ''}
                            telefono={cliente.telefono} puedeEditar={puedeEditarFicha} />

                        {/* ── 2 · La historia por mes (tocar un mes filtra) ── */}
                        {meses.length > 0 && (
                            <section data-surface="card" className="p-4 md:p-5 flex flex-col gap-3 min-w-0">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <Titulo icono={BarChart3}>Historia por mes</Titulo>
                                        <p className="text-caption text-content-3 mt-1">Toca un mes para ver solo sus movimientos.</p>
                                    </div>
                                    <SegmentedControl size="sm" value={unidad} onChange={setUnidad} label="Ver en"
                                        options={[
                                            { value: 'puntos', label: 'Puntos' },
                                            { value: 'dolares', label: 'Dólares' },
                                        ]} />
                                </div>
                                <Suspense fallback={<div className="animate-pulse rounded-card bg-surface-card-hover" style={{ height: 170 }} />}>
                                    <GraficaCliente meses={meses} unidad={unidad} activo={mesElegido} onElegir={elegirMes} />
                                </Suspense>
                            </section>
                        )}

                        {/* ── 3 · Los movimientos ─────────────────────────── */}
                        <section className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <Titulo icono={History}>Movimientos</Titulo>
                                <div className="flex flex-wrap items-center gap-2">
                                    {mesElegido && (
                                        <Button variant="ghost" size="sm" icon={X} onClick={() => elegirMes(null)}>
                                            <span className="capitalize">{nombreMes(mesElegido)}</span>
                                        </Button>
                                    )}
                                    <SearchInput size="sm" value={busqueda}
                                        onChange={(v) => { setBusqueda(v); setMostrar(DE_A); }}
                                        placeholder="Documento o vendedor…"
                                        ariaLabel="Buscar en los movimientos del cliente" />
                                    <SegmentedControl size="sm" value={filtro} onChange={cambiarFiltro}
                                        label="Tipo de movimiento" options={FILTROS} />
                                </div>
                            </div>

                            {filtrados.length === 0 ? (
                                <p className="text-body-sm text-content-3 py-4 text-center">
                                    {movimientos.length === 0 ? 'Sin movimientos todavía.' : 'Nada con ese filtro.'}
                                </p>
                            ) : (
                                <div className="flex flex-col gap-4">
                                    {grupos.map((g) => (
                                        <div key={g.clave} data-surface="card" className="overflow-hidden min-w-0">
                                            <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-divider">
                                                <p className="text-caption font-black text-content-2 capitalize">{nombreMes(g.clave)}</p>
                                                <p className="text-caption text-content-3 tabular-nums">
                                                    {g.entra > 0 && <span>+{pts(g.entra)}</span>}
                                                    {g.entra > 0 && g.sale > 0 && <span> · </span>}
                                                    {g.sale > 0 && <span>−{pts(g.sale)}</span>}
                                                </p>
                                            </div>
                                            <div className="flex flex-col divide-y divide-divider">
                                                {g.filas.map((m) => <Movimiento key={`${m.tipo}-${m.id}`} m={m} sala={sala(m.sucursal)} info={infoDe(m)} />)}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {filtrados.length > mostrar && (
                                <div className="flex justify-center">
                                    <Button variant="ghost" size="sm" onClick={() => setMostrar((n) => n + DE_A)}>
                                        Ver {Math.min(DE_A, filtrados.length - mostrar)} más de {filtrados.length - mostrar}
                                    </Button>
                                </div>
                            )}
                        </section>

                        {vencimientos.length > 1 && (
                            <section className="flex flex-col gap-2">
                                <Titulo icono={CalendarClock}>Cuándo vencen</Titulo>
                                <div className="flex flex-wrap gap-2">
                                    {vencimientos.map((v) => (
                                        <span key={v.vence_el} data-surface="card"
                                            className="px-3 py-2 text-caption text-content-2 tabular-nums">
                                            <span className="font-black text-content">{pts(v.puntos)}</span> el {fechaNumerica(v.vence_el)}
                                        </span>
                                    ))}
                                </div>
                            </section>
                        )}

                        {(datos.cuentas_anteriores ?? []).length > 0 && (
                            <section className="flex flex-col gap-2">
                                <Titulo icono={History}>Del sistema anterior</Titulo>
                                {datos.cuentas_anteriores.map((a) => (
                                    <p key={a.id} className="text-caption text-content-2">
                                        Cuenta <span className="font-bold tabular-nums">{a.id}</span>
                                        {a.como === 'manual'
                                            ? <> · asignada a mano el {fechaNumerica(a.cuando)}{a.nota ? `: «${a.nota}»` : ''}</>
                                            : <> · pasó por su DUI</>}
                                    </p>
                                ))}
                            </section>
                        )}

                    </div>
                )}
            </LiquidModal.Body>

            <LiquidModal.Footer>
                <div className="flex items-center justify-between gap-3 w-full">
                    <p className="text-caption text-content-3 whitespace-nowrap">
                        {movimientos.length > 0 && `${pts(movimientos.length)} movimientos`}
                    </p>
                    <Button variant="ghost" onClick={onClose}>Cerrar</Button>
                </div>
            </LiquidModal.Footer>
        </>
    );
}

/**
 * Lo acumulado, repartido: cuánto sigue disponible, cuánto se canjeó y cuánto
 * venció. Una barra apilada — el ANCHO es el dato, por eso `data-medida="dato"`
 * (el barrido del teléfono no le exige el alto de un dedo).
 */
function Reparto({ ganados, saldo, canjeado, vencido, anulado }) {
    if (ganados <= 0) return null;
    const partes = [
        { clave: 'saldo',    rotulo: 'Para canjear', valor: saldo,    color: 'bg-[var(--chart-1)]' },
        { clave: 'canjeado', rotulo: 'Canjeados',   valor: canjeado, color: 'bg-[var(--chart-6)]' },
        { clave: 'vencido',  rotulo: 'Vencidos',    valor: vencido,  color: 'bg-content-3' },
        { clave: 'anulado',  rotulo: 'Anulados',    valor: anulado,  color: 'bg-danger' },
    ].filter((p) => p.valor > 0);
    return (
        <div className="flex flex-col gap-2">
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-card-hover gap-0.5" data-medida="dato"
                role="img" aria-label={partes.map((p) => `${p.rotulo} ${pts(p.valor)}`).join(', ')}>
                {partes.map((p) => (
                    <span key={p.clave} className={`h-full ${p.color}`} style={{ width: `${(p.valor / ganados) * 100}%` }} />
                ))}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
                {partes.map((p) => (
                    <span key={p.clave} className="inline-flex items-center gap-1.5 text-caption text-content-3">
                        <PuntoDeEstado className={p.color} />
                        {p.rotulo} <span className="font-bold text-content-2 tabular-nums">{Math.round((p.valor / ganados) * 100)}%</span>
                    </span>
                ))}
            </div>
        </div>
    );
}

// Los motivos más comunes, para que el libro se pueda leer después. «Otro»
// obliga a escribir la nota.
// Los motivos son del núcleo (`MOTIVOS_DE_AJUSTE_PUNTOS`): también los ofrece la app.
const MOTIVOS_DE_AJUSTE = MOTIVOS_DE_AJUSTE_PUNTOS.map((m) => ({ value: m, label: m }));

/**
 * Dar o quitar puntos a mano (decisión del usuario, 2026-09-28: «debe haber
 * una forma de asignar puntos y restar manual, sólo con permiso»). El permiso
 * es `puntos_ajustar` y la base lo vuelve a exigir; también exige el motivo y
 * rechaza quitar más de lo que el cliente tiene. Antes del arranque la base lo
 * rechaza —el saldo todavía lo manda el sistema anterior— y acá se dice por qué.
 */
function AjustarPuntos({ customerId, nombre, saldo, onCerrar, onHecho }) {
    const showToast = useToastStore((s) => s.showToast);
    const [sentido, setSentido] = useState('dar');
    const [cantidad, setCantidad] = useState('');
    const [motivo, setMotivo] = useState('');
    const [nota, setNota] = useState('');
    const [guardando, setGuardando] = useState(false);

    const n = Number(cantidad) || 0;
    const quitaDeMas = sentido === 'quitar' && n > saldo;
    // Lo que falta y en qué campo (2026-11-14): el aviso lleva hasta él.
    const queFalta = !n ? { texto: 'Escribe cuántos puntos.', campo: 'puntos_ajuste' }
        : !motivo ? { texto: 'Elige el motivo.', campo: 'motivo_ajuste' }
        : motivo === 'Otro' && !nota.trim() ? { texto: 'Con «Otro», escribe el detalle.', campo: 'nota_ajuste' }
        : quitaDeMas ? { texto: `Tiene ${pts(saldo)} puntos; no se le pueden quitar ${pts(n)}.`, campo: 'puntos_ajuste' } : null;
    const falta = queFalta?.texto ?? null;

    const guardar = async () => {
        if (falta) return;
        setGuardando(true);
        try {
            // La bitácora la anota `ajustarPuntos` (D3).
            const r = await ajustarPuntos({ customerId, puntos: sentido === 'dar' ? n : -n, motivo, nota }, { nombre });
            showToast(sentido === 'dar' ? 'Puntos dados' : 'Puntos quitados',
                `Ahora tiene ${pts(r?.saldo)} puntos.`, 'success');
            onHecho?.();
        } catch (e) {
            showToast('No se pudo ajustar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    return (
        <section data-surface="card" className="p-4 md:p-5 flex flex-col gap-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Titulo icono={SlidersHorizontal}>Dar o quitar puntos</Titulo>
                <SegmentedControl size="sm" value={sentido} onChange={setSentido} label="Qué hacer"
                    options={[{ value: 'dar', label: 'Dar' }, { value: 'quitar', label: 'Quitar' }]} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <PortalInput label="Puntos" name="puntos_ajuste" value={cantidad} inputMode="numeric"
                    placeholder="50"
                    onChange={(e) => setCantidad(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    helperText={n ? `Equivalen a ${dolares(n)}` : undefined} />
                <div className="flex flex-col gap-1.5 min-w-0" data-campo="motivo_ajuste">
                    {/* El mismo rótulo que «Puntos» y «Detalle» (`PortalInput`). */}
                    <span className={rotuloCampo()}>Motivo</span>
                    <LiquidSelect value={motivo} onChange={setMotivo} options={MOTIVOS_DE_AJUSTE}
                        placeholder="Elegir motivo" clearable={false} ariaLabel="Motivo del ajuste" />
                </div>
            </div>
            <PortalInput label="Detalle" name="nota_ajuste" value={nota}
                placeholder={motivo === 'Otro' ? 'Obligatorio con «Otro»' : 'Opcional: ticket, promoción, quién lo pidió'}
                onChange={(e) => setNota(e.target.value.slice(0, 200))} />
            <div className="flex flex-wrap items-center justify-between gap-3">
                {queFalta ? <AvisoDeFalta motivo={queFalta.texto} onIr={() => irAlCampo(queFalta.campo)} /> : (
                    <p className="text-caption text-content-2">
                        {`${sentido === 'dar' ? 'Se le darán' : 'Se le quitarán'} ${pts(n)} puntos (${dolares(n)}). Quedará con ${pts(sentido === 'dar' ? saldo + n : saldo - n)}.`}
                    </p>
                )}
                <div className="flex gap-2">
                    <Button variant="ghost" size="sm" onClick={onCerrar} disabled={guardando}>Cancelar</Button>
                    <Button variant="primary" size="sm" onClick={guardar} disabled={!!falta || guardando} loading={guardando}>
                        {sentido === 'dar' ? 'Dar puntos' : 'Quitar puntos'}
                    </Button>
                </div>
            </div>
        </section>
    );
}

/**
 * El regalo de una promoción de puntos (2026-11-30): una cantidad fija, una
 * vez por persona y con su propio vencimiento. La base decide si se puede
 * (`puntos_regalar_promocion`); acá sólo se confirma lo que va a pasar.
 */
function RegalarPromocion({ customerId, nombre, promocion, saldo, onCerrar, onHecho }) {
    const showToast = useToastStore((s) => s.showToast);
    const [guardando, setGuardando] = useState(false);
    const vence = fechaTexto(promocion.vence_el, { weekday: 'long', day: 'numeric', month: 'long' });

    const regalar = async () => {
        setGuardando(true);
        try {
            const r = await regalarPromocionDePuntos({ customerId, clave: promocion.clave }, { nombre });
            showToast('Puntos regalados',
                `Ahora tiene ${pts(r?.saldo)} puntos. Los ${pts(r?.puntos)} del regalo vencen el ${fechaTexto(r?.vence_el, { weekday: 'long', day: 'numeric', month: 'long' })}.`, 'success');
            onHecho?.();
        } catch (e) {
            showToast('No se pudo regalar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    return (
        <section data-surface="card" className="p-4 md:p-5 flex flex-col gap-4 min-w-0">
            <Titulo icono={Gift}>{promocion.nombre}</Titulo>
            <p className="text-body text-content-2">
                {`Se le darán ${pts(promocion.puntos)} puntos (${dolares(promocion.puntos)}). Quedará con ${pts(saldo + promocion.puntos)}.`}
                {' '}
                <span className="text-content-1 font-semibold">{`Puede usarlos hasta el ${vence}.`}</span>
                {' Después vencen.'}
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={onCerrar} disabled={guardando}>Cancelar</Button>
                <Button variant="primary" size="sm" icon={Gift} onClick={regalar} disabled={guardando} loading={guardando}>
                    Regalar puntos
                </Button>
            </div>
        </section>
    );
}

/**
 * El cliente en observación (Reglamento v2, cláusula 8.2): se le anuló una
 * compra después de canjear sus puntos y no se pudieron descontar enteros.
 * Sólo es una marca —no bloquea el canje ni le cobra nada después
 * (decisión del usuario, 2026-10-23)—; la abre la base sola y la cierra quien
 * puede dar o quitar puntos, con la nota de qué se revisó.
 */
function ObservacionDelCliente({ customerId, nombre, sala, puedeCerrar, version, onHecho }) {
    const showToast = useToastStore((s) => s.showToast);
    const [casos, setCasos] = useState([]);
    const [cerrando, setCerrando] = useState(false);
    const [nota, setNota] = useState('');
    const [guardando, setGuardando] = useState(false);

    useEffect(() => {
        let vivo = true;
        fetchObservacionDeCliente(customerId)
            .then((c) => { if (vivo) setCasos(c); })
            .catch((e) => console.warn('[puntos] observación', e?.message));
        return () => { vivo = false; };
    }, [customerId, version]);

    if (!casos.length) return null;

    const cerrar = async () => {
        if (!nota.trim()) return;
        setGuardando(true);
        try {
            // La bitácora la anota `cerrarObservacion`.
            await cerrarObservacion({ customerId, nota }, { nombre });
            showToast('Observación cerrada', 'El cliente ya no está en observación.', 'success');
            setCerrando(false);
            setNota('');
            onHecho?.();
        } catch (e) {
            showToast('No se pudo cerrar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    return (
        <Notice variant="warning" bloque>
            <div className="flex flex-col gap-3 min-w-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="font-black flex items-center gap-1.5"><Eye size={14} className="shrink-0" /> En observación</p>
                        <p className="mt-0.5">
                            {casos.length === 1
                                ? 'Se le anuló una compra después de canjear los puntos que esa compra le dio.'
                                : `Se le anularon ${casos.length} compras después de canjear los puntos que le dieron.`}
                        </p>
                    </div>
                    {puedeCerrar && !cerrando && (
                        <Button variant="secondary" size="sm" onClick={() => setCerrando(true)}>Cerrar observación</Button>
                    )}
                </div>
                <ul className="flex flex-col gap-1">
                    {casos.map((c) => (
                        <li key={c.id} className="text-caption tabular-nums">
                            {fechaNumerica(c.created_at)}
                            {sala(c.sucursal) ? ` · ${sala(c.sucursal)}` : ''} · {c.motivo}
                        </li>
                    ))}
                </ul>
                {cerrando && (
                    <div className="flex flex-col gap-2">
                        <PortalInput label="Qué se revisó" name="nota_observacion" value={nota}
                            placeholder="Ej.: se habló con el cliente, la anulación fue un error de caja"
                            onChange={(e) => setNota(e.target.value.slice(0, 200))} />
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            {!nota.trim() && <AvisoDeFalta motivo="Escribe qué se revisó." onIr={() => irAlCampo('nota_observacion')} />}
                            <Button variant="ghost" size="sm" onClick={() => { setCerrando(false); setNota(''); }} disabled={guardando}>Cancelar</Button>
                            <Button variant="primary" size="sm" onClick={cerrar} disabled={!nota.trim() || guardando} loading={guardando}>
                                Cerrar observación
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </Notice>
    );
}

const TIPOS_DE_PERSONA = [{ value: 'natural', label: 'Persona natural' }, { value: 'juridica', label: 'Persona jurídica' }];

/**
 * Persona natural o jurídica (Reglamento v2, cláusula 2.2): desde el 15 de
 * noviembre sólo la natural acumula. La base lo decide sola cuando el nombre
 * lleva una forma legal (S.A. DE C.V., ASOCIACIÓN…) y pide evaluar los nombres
 * de negocio (farmacia, clínica…), que pueden ser de una persona natural.
 * Lo decide quien puede dar o quitar puntos; los demás sólo lo ven.
 */
function TipoDePersona({ customerId, nombre, puedeCambiar }) {
    const showToast = useToastStore((s) => s.showToast);
    const [ficha, setFicha] = useState(null);
    const [guardando, setGuardando] = useState(false);

    useEffect(() => {
        let vivo = true;
        fetchTipoDePersona(customerId)
            .then((f) => { if (vivo) setFicha(f); })
            .catch((e) => console.warn('[puntos] tipo de persona', e?.message));
        return () => { vivo = false; };
    }, [customerId]);

    if (!ficha) return null;
    const juridica = ficha.tipo_persona === 'juridica';
    const porEvaluar = ficha.tipo_persona_revisar;
    // Una natural decidida sola no necesita aviso: es el caso de casi todas.
    if (!juridica && !porEvaluar && !puedeCambiar) return null;

    const elegir = async (tipo) => {
        if (guardando || (tipo === ficha.tipo_persona && !porEvaluar)) return;
        setGuardando(true);
        try {
            // La bitácora la anota `guardarTipoDePersona`.
            await guardarTipoDePersona({ customerId, tipo }, { nombre });
            setFicha({ tipo_persona: tipo, tipo_persona_revisar: false, tipo_persona_manual_at: new Date().toISOString() });
            showToast('Tipo de persona guardado',
                tipo === 'juridica' ? 'Desde el 15 de noviembre este cliente no acumula puntos.' : 'El cliente acumula puntos como persona natural.', 'success');
        } catch (e) {
            showToast('No se pudo guardar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    const texto = porEvaluar
        ? 'Su nombre parece de un negocio. Hay que decidir si es persona natural o jurídica: desde el 15 de noviembre sólo la persona natural acumula. Mientras tanto acumula.'
        : juridica
            ? `Es persona jurídica${ficha.tipo_persona_manual_at ? '' : ' por su nombre'}: desde el 15 de noviembre no acumula puntos.`
            : 'Persona natural: acumula puntos.';

    return (
        <Notice variant={porEvaluar ? 'warning' : juridica ? 'info' : 'neutral'} bloque>
            <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
                <p className="min-w-0 flex-1">{texto}</p>
                {puedeCambiar && (
                    <SegmentedControl size="sm" label="Tipo de persona" options={TIPOS_DE_PERSONA}
                        value={porEvaluar ? null : ficha.tipo_persona} onChange={elegir} disabled={guardando} />
                )}
            </div>
        </Notice>
    );
}

/** Un dato del saldo: rótulo con su ícono, el número y una línea de contexto. */
function Dato({ icono: Icono, rotulo, valor, sub }) {
    return (
        <div className="min-w-0">
            <dt className="text-caption font-bold text-content-3 flex items-center gap-1.5 truncate">
                <Icono size={13} className="shrink-0" /> {rotulo}
            </dt>
            <dd className="text-body-lg font-black tabular-nums text-content leading-tight mt-1 truncate">{valor}</dd>
            {sub && <dd className="text-caption text-content-3 truncate">{sub}</dd>}
        </div>
    );
}

// Cómo se dice quién hizo el movimiento (2026-09-28). En lo automático —la
// compra, el canje— la persona es quien vendió.
const ROL = { 'vendió': 'Vendió', 'ajustó': 'Ajustó' };

function Movimiento({ m, sala, info = {} }) {
    const t = TIPO[m.tipo] ?? TIPO.ajuste;
    const Icono = t.icono;
    const p = Number(m.puntos) || 0;
    // El rótulo ya dice «Compra» o «Canje»: del motivo se quita esa palabra
    // para no leer «Compra · compra». Y si ya se sabe el documento, se muestra
    // ése en vez del «ticket …» del sistema anterior.
    const detalle = detalleDeMovimiento(m, info);   // núcleo (`puntosTexto`)
    // Regla del portal: quien hizo algo sale con FOTO y nombre + apellido
    // (`AvatarConEstado` + `shortEmployeeName`). Va en su propia línea: en el
    // teléfono, pegado a la fecha y la sala, se cortaba en «Vendió Monic…».
    const persona = info.quien && info.quien !== 'Automático'
        ? { id: info.quien_id, name: info.quien } : null;
    return (
        <div className="flex items-center gap-3 px-4 py-3 min-w-0">
            <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${t.burbuja}`}>
                <Icono size={16} />
            </span>
            <div className="min-w-0 flex-1">
                <p className="text-body-sm font-bold text-content truncate">
                    {rotuloDeMovimiento(m)}
                    {detalle ? <span className="font-normal text-content-3"> · {detalle}</span> : null}
                </p>
                <p className="text-caption text-content-3 tabular-nums truncate">
                    {[montoDeVenta(m, info), fechaNumerica(m.fecha), sala].filter(Boolean).join(' · ')}
                </p>
                {persona ? (
                    <p className="text-caption text-content-3 flex items-center gap-1.5 mt-1 min-w-0">
                        <AvatarConEstado emp={persona} px={20} marco="" />
                        <span className="truncate">
                            {ROL[info.rol] ?? ''} <span className="font-bold text-content-2">{shortEmployeeName(persona)}</span>
                        </span>
                    </p>
                ) : info.quien === 'Automático' ? (
                    <p className="text-caption text-content-3 mt-1">Automático</p>
                ) : null}
            </div>
            <div className="text-right shrink-0">
                <p className="text-body-sm font-black tabular-nums text-content">
                    {p > 0 ? '+' : '−'}{pts(Math.abs(p))}
                </p>
                <p className="text-caption text-content-3 tabular-nums">{valeTexto(p)}</p>
            </div>
        </div>
    );
}

function Titulo({ icono: Icono, children }) {
    return (
        <TituloDeSeccion nivel="seccion" className="flex items-center gap-2">
            <Icono size={14} /> {children}
        </TituloDeSeccion>
    );
}
