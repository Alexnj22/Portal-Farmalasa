// Las pestañas de «Cargar compra» que no son la de entrada (Por confirmar,
// Erróneos, Por llegar, Registro) y el formulario de factura en papel. Viven
// aparte y se cargan al abrirlas: la pantalla abre en «Facturas» (2026-11-06).

import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { AlertTriangle, CheckCircle2, BookMarked, HelpCircle, ListChecks, RefreshCw, EyeOff, Layers, FileText, Plus, Trash2, Undo2, FileUp, Search, PackagePlus, QrCode, Smartphone } from 'lucide-react';
import FilterBar from '../../components/common/FilterBar';
import CarrilCards from '../../components/common/CarrilCards';
import StatCard from '../../components/common/StatCard';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import LiquidModal from '../../components/common/LiquidModal';
import PortalInput from '../../components/common/PortalInput';
import SegmentedControl from '../../components/common/SegmentedControl';
import ConfirmModal from '../../components/common/ConfirmModal';
import FileField from '../../components/common/FileField';
import Checkbox from '../../components/common/Checkbox';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { saveDraft, loadDraft, clearDraft } from '@nucleo/utils/draftUtils';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import TablePagination, { PAGE_SIZE_OPTIONS } from '../../components/common/TablePagination';
import { confirmarProducto, fetchProductosPorConfirmar, barrerDocumentos, apartarRenglon, fetchErroneos, adjuntarNotaDeCredito, adjuntarNotaEnPapel, darSalidaErroneo, deshacerErroneo, comprobarSalidaErroneo, erroneoYaEnVencidos, fetchProveedoresParaPapel, guardarFacturaEnPapel, traerCompraDeHacienda, fetchRegistroDeCompras, fetchPorLlegar, marcarPorLlegar, recibirPorLlegar, adjuntarNotaAFaltante, adjuntarNotaEnPapelAFaltante, darSalidaFaltante, comprobarSalidaFaltante, fetchNotasAutomaticas, fetchNotasSinProcesar, simularNotaDeCredito, procesarNotaDeCredito, fetchEntregasPendientes } from '@nucleo/data/cargarCompra';
import { exportCsv } from '@nucleo/utils/csvExport';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { fechaNumerica, hoySV, sumarDias } from '@nucleo/utils/fecha';
import { ORIGEN } from './cargarCompraComun';
import { lotesDelRegistro, lotesDelRegistroParaCsv, sumaDeFacturaEnPapel, vencesDeLoRecibido, numeroDeNota as numeroCorto, unidadesTexto as unidadesTxt, pendienteDeNota as pendienteDe, estadoDeNota, revisionDeNota, deDondeSale, ESTADO_DE_RENGLON, textoDeEntrega, DIAS_ENTREGA_SIN_NOTA } from '@nucleo/utils/cargaDeCompra';
import { Llegaron, BuscadorProducto, VencesDeLoRecibido } from './CargarCompraPiezas';
import { codigoGeneracionDeTexto } from '@nucleo/utils/codigoDeGeneracion';
import useCoarsePointer from '../../plataforma/useCoarsePointer';
import { hayCamaraEnVivo } from '@plataforma/leerQrDeFoto';

import { mensajeSiHay, mensajeAmigable } from '@nucleo/utils/errorMessages';
// La cámara y el QR para el teléfono: sólo al apretar el botón (`@zxing`).
const LectorDeCodigo = lazy(() => import('../../components/common/LectorDeCodigo'));
const DialogoDeCaptura = lazy(() => import('../../components/common/DialogoDeCaptura'));
const traspaso = () => import('@nucleo/data/capturaDeFoto');

const ESTADO_POR_LLEGAR = {
    por_llegar:   { label: 'Por llegar',        variant: 'warning' },
    reclamar:     { label: 'Pedir nota',        variant: 'danger' },
    llego:        { label: 'Llegó',             variant: 'success' },
    con_nota:      { label: 'Con nota de crédito', variant: 'success' },
    saliendo:      { label: 'Saliendo…',           variant: 'warning' },
    sin_verificar: { label: 'Comprobar si salió',  variant: 'danger' },
    nota_credito:  { label: 'Salió con su nota',   variant: 'neutral' },
};
// Pasado este plazo sin llegar, la fila sugiere pedir la nota de crédito.
const DIAS_PARA_RECLAMAR = 15;

const COLS_REGISTRO = [
    { key: 'fecha',    label: 'Fecha',      align: 'left'   },
    { key: 'producto', label: 'Producto',   align: 'left'   },
    { key: 'cant',     label: 'Unidades',   align: 'right'  },
    { key: 'costo',    label: 'Costo c/u',  align: 'right'  },
    { key: 'vineta',   label: 'Regular',    align: 'right'  },
    { key: 'lote',     label: 'Lote · vence', align: 'left', hideBelow: 'lg' },
    { key: 'sistema',  label: 'Comprobado', align: 'center', hideBelow: 'md' },
    { key: 'por',      label: 'Cargó',      align: 'left',   hideBelow: 'lg' },
];
const TIPO_REGISTRO = {
    regalo:  { label: 'Regalo',   variant: 'info' },
    erroneo: { label: 'Erróneo',  variant: 'warning' },
    consumo: { label: 'Consumo',  variant: 'neutral' },
};
const EN_SISTEMA = {
    cuadra:    { label: 'Cuadra',    variant: 'success' },
    difiere:   { label: 'Difiere',   variant: 'danger' },
    sin_copia: { label: 'Pendiente', variant: 'neutral' },
};
const pct = (a, b) => (a > 0 && b > 0 ? (b - a) / a * 100 : null);

/** «1 renglón» / «3 renglones» — el «(es)» de las plantillas se lee a máquina. */
const plural = (n, uno, muchos) => `${n} ${Number(n) === 1 ? uno : muchos}`;

// El filtro NO se llama «Por confirmar»: así se llama la pestaña, y dos
// controles con el mismo rótulo en la misma pantalla se leen como uno solo.
//
// Los cuatro estados los recorta la BASE. Con dos —«Sin resolver» y «Todos»— no
// alcanzaba y además «Todos» mentía: la consulta trae 500 filas de 3,016 con
// las pendientes adelante, así que lo apartado y lo confirmado no entraba nunca
// y no había forma de llegar a ninguno de los dos desde la pantalla.
const ESTADOS = [
    { value: 'pendientes', label: 'Sin resolver'     },
    { value: 'apartados',  label: 'No son productos' },
    { value: 'resueltos',  label: 'Confirmados'      },
    { value: 'todos',      label: 'Todos'            },
];

// Las tarjetas de arriba cuentan lo que hay en pantalla, así que su rótulo
// tiene que decir QUÉ están contando. «Preguntas» sobre una lista de apartados
// es un número correcto con el nombre de otra cosa.
const RESUMEN = {
    pendientes: { icon: ListChecks, label: 'Preguntas',   renglones: 'que se destraban' },
    apartados:  { icon: EyeOff,     label: 'Apartados',   renglones: 'que dejan de preguntarse' },
    resueltos:  { icon: BookMarked, label: 'Confirmados', renglones: 'ya resueltos' },
    todos:      { icon: Layers,     label: 'En la lista', renglones: 'en total' },
};

/* Lo que un proveedor mandó por error: entró con su compra, pasó a Bodega de
 * vencidos, y espera su nota de crédito. Acá se ve qué era de verdad —aunque
 * en el sistema figure como el genérico— y se le adjunta la nota. */
const ESTADO_ERRONEO = {
    por_mover:   { label: 'Por pasar a vencidos', variant: 'warning' },
    en_vencidos: { label: 'En vencidos · falta nota', variant: 'info' },
    con_nota:    { label: 'Con nota de crédito', variant: 'success' },
    saliendo:    { label: 'Saliendo…', variant: 'warning' },
    salio:       { label: 'Ya salió', variant: 'neutral' },
    sin_verificar: { label: 'Comprobar si salió', variant: 'danger' },
    deshaciendo: { label: 'Volviendo al estante…', variant: 'warning' },
};

/**
 * La nota de crédito en PAPEL de un producto erróneo (2026-10-30). Se escribe
 * lo que dice el papel; al dar salida, el portal la registra en el libro de
 * compras como documento impreso. El total se calcula: escribirlo aparte era
 * una tercera cifra que podía no cuadrar con las otras dos.
 */
function NotaEnPapel({ fila, onListo, onCancelar, adjuntar = adjuntarNotaEnPapel }) {
    const [n, setN] = useState({ serie: '', numero: '', fecha: '', subtotal: '', iva: '' });
    const [guardando, setG] = useState(false);
    const [error, setError] = useState('');
    const poner = (k, v) => setN(x => ({ ...x, [k]: v }));
    const total = Math.round(((Number(n.subtotal) || 0) + (Number(n.iva) || 0)) * 100) / 100;
    const guardar = async () => {
        setG(true); setError('');
        const { error: e } = await adjuntar(fila.id, {
            ...n, subtotal: Number(n.subtotal), iva: Number(n.iva), total,
        });
        setG(false);
        if (e) { setError(e === 'FORBIDDEN' ? 'No tienes permiso para adjuntar la nota.' : e); return; }
        onListo();
    };
    return (
        <div className="mt-2 flex flex-col gap-2">
            <div className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
                <PortalInput compact labelDenso label="Serie" value={n.serie} onChange={e => poner('serie', e.target.value)} />
                <PortalInput compact labelDenso label="Número" value={n.numero} onChange={e => poner('numero', e.target.value)} />
                <PortalInput compact labelDenso label="Fecha" type="date" value={n.fecha} onChange={e => poner('fecha', e.target.value)} />
                <PortalInput compact labelDenso label="Subtotal" prefix="$" inputMode="decimal" maskType="DECIMAL"
                    value={n.subtotal} onChange={e => poner('subtotal', e.target.value)} />
                <PortalInput compact labelDenso label="IVA" prefix="$" inputMode="decimal" maskType="DECIMAL"
                    value={n.iva} onChange={e => poner('iva', e.target.value)} />
                <p className="text-label text-content tabular-nums pb-2">Total <b>{formatMoney(total)}</b></p>
            </div>
            {error && <Notice variant="danger">{error}</Notice>}
            <div className="flex items-center gap-2">
                <Button size="xs" loading={guardando} onClick={guardar}
                    disabled={!n.serie.trim() || !n.numero.trim() || !n.fecha || !(Number(n.subtotal) > 0) || !(Number(n.iva) > 0)}>
                    Adjuntar nota en papel
                </Button>
                <Button size="xs" variant="ghost" onClick={onCancelar}>Cancelar</Button>
            </div>
        </div>
    );
}

const LIBRO_PAPEL = {
    pendiente: null,
    enviando: 'registrándose en el libro…',
    registrada: 'ya está en el libro de compras',
    sin_verificar: 'se mandó al libro y no se pudo comprobar. Revísala',
    fallida: 'el libro no la aceptó',
};

// El registro de compras: lo que el portal cargó, renglón por renglón, tal
// como viajó al sistema. No se edita — lo escribe la base al confirmarse la
// carga (`compra_registro`). «Comprobado» lo cruza contra la copia de la
// compra que llega del sistema: mismo producto, cantidad y costo.
export function TabRegistro({ busca }) {
    const [desde, setDesde] = useState(() => sumarDias(hoySV(), -30));
    const [hasta, setHasta] = useState(() => hoySV());
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState('');

    useEffect(() => {
        let vivo = true;
        fetchRegistroDeCompras(desde, hasta).then(({ filas: f, error: e }) => {
            if (!vivo) return;
            setError(e ?? ''); setFilas(f);
        });
        return () => { vivo = false; };
    }, [desde, hasta]);

    const vista = useMemo(() => (filas ?? []).filter(f => !busca
        || tokenMatch(busca, f.producto ?? '', f.descripcion_proveedor ?? '', f.proveedor_nombre ?? '', f.numero_documento ?? '', ...lotesDelRegistro(f).map(l => l.lote ?? ''))),
    [filas, busca]);
    const difieren = vista.filter(f => f.en_sistema === 'difiere').length;

    const exportar = () => {
        const n = (v) => (v == null ? '' : v);
        exportCsv(
            ['Fecha', 'Tipo de factura', 'Numero de factura', 'Numero de control', 'NIT proveedor', 'Proveedor', 'Uso', 'Tipo',
             'ID producto', 'Producto', 'Codigo proveedor', 'Descripcion proveedor', 'Presentacion', 'Unidades por presentacion',
             'Cantidad', 'Unidades', 'Precio lista', 'Descuento producto', 'Descuento pie %', 'Costo presentacion',
             'Costo unidad', 'Costo anterior', 'Variacion costo %', 'Regular', 'Regular anterior', 'Lote', 'Vence',
             'Enviado a sucursales', 'Comprobado', 'Cargado por', 'Cargado el', 'Carga', 'Numero de compra'],
            vista.map(f => [
                f.fecha_documento, n(f.tipo_documento), n(f.numero_documento), n(f.numero_control), n(f.proveedor_nit), n(f.proveedor_nombre),
                n(f.uso), f.tipo, n(f.erp_product_id), n(f.producto), n(f.codigo_proveedor), n(f.descripcion_proveedor), n(f.presentacion),
                n(f.unidades_por_presentacion), n(f.cantidad), n(f.unidades), n(f.precio_lista), n(f.descuento_renglon), n(f.descuento_pie_pct),
                n(f.costo), n(f.costo_unidad), n(f.costo_anterior), n(pct(f.costo_anterior, f.costo)?.toFixed(2)),
                n(f.vineta), n(f.vineta_anterior),
                ...lotesDelRegistroParaCsv(f),
                f.reparto ? Object.values(f.reparto).reduce((a, b) => a + Number(b), 0) : '',
                n(EN_SISTEMA[f.en_sistema]?.label), shortEmployeeName(f.cargado_por_nombre ?? ''), n(f.cargado_at), f.carga_id, n(f.erp_compra_id),
            ]),
            `registro-de-compras-${desde}-a-${hasta}.csv`, 'cargar_compra');
    };

    return (
        <div className="space-y-3">
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            <div className="flex flex-wrap items-end gap-2">
                <PortalInput compact labelDenso label="Desde" type="date" value={desde} max={hasta} onChange={e => e.target.value && setDesde(e.target.value)} />
                <PortalInput compact labelDenso label="Hasta" type="date" value={hasta} min={desde} onChange={e => e.target.value && setHasta(e.target.value)} />
                <span className="flex-1" />
                <Button size="sm" variant="secondary" disabled={!vista.length} onClick={exportar}>Descargar CSV</Button>
            </div>
            {difieren > 0 && (
                <Notice variant="danger" icon={AlertTriangle}>
                    {difieren === 1 ? 'Un producto tiene' : `${difieren} productos tienen`} cantidad o costo distintos a la compra registrada en Bodega. Revísalo.
                </Notice>
            )}
            <DataTable columns={COLS_REGISTRO} dense loading={filas === null}
                empty={error ? { icon: AlertTriangle, message: 'No se pudo cargar la lista' } : { icon: CheckCircle2, message: 'Sin compras cargadas desde el portal en estas fechas' }}
                movil={{ identidad: 'producto', ancla: 'costo' }}>
                {vista.map((f, i) => {
                    const dC = pct(f.costo_anterior, f.costo);
                    const dV = pct(f.vineta_anterior, f.vineta);
                    const tipo = TIPO_REGISTRO[f.tipo];
                    const sis = EN_SISTEMA[f.en_sistema];
                    return (
                        <DataRow key={`${f.carga_id}-${f.renglon}`} index={i}>
                            <DataCell>
                                <p className="tabular-nums">{fechaNumerica(f.fecha_documento)}</p>
                                <p className="text-micro text-content-3 truncate max-w-[12rem]">{f.proveedor_nombre}</p>
                            </DataCell>
                            <DataCell>
                                <p className="font-bold text-content">{f.producto ?? f.descripcion_proveedor}</p>
                                <p className="text-micro text-content-3">
                                    {f.presentacion ?? '—'}
                                    {tipo && <Badge size="sm" variant={tipo.variant} className="ml-1">{tipo.label}</Badge>}
                                </p>
                            </DataCell>
                            <DataCell align="right" className="tabular-nums">{Number(f.unidades ?? 0)}</DataCell>
                            <DataCell align="right" className="tabular-nums">
                                <p>{f.costo_unidad != null ? formatMoney(f.costo_unidad) : '—'}</p>
                                {dC != null && Math.abs(dC) >= 0.5 && (
                                    <p className={`text-micro font-bold ${dC > 0 ? 'text-danger-text' : 'text-success-text'}`}>
                                        {dC > 0 ? '+' : ''}{dC.toFixed(1)} %
                                    </p>
                                )}
                            </DataCell>
                            <DataCell align="right" className="tabular-nums">
                                <p>{f.vineta != null ? formatMoney(f.vineta) : '—'}</p>
                                {dV != null && Math.abs(dV) >= 0.5 && (
                                    <p className="text-micro font-bold text-warning-text">antes {formatMoney(f.vineta_anterior)}</p>
                                )}
                            </DataCell>
                            <DataCell>
                                {lotesDelRegistro(f).length > 1 ? lotesDelRegistro(f).map((l, k) => (
                                    <div key={k}>
                                        <p>{l.lote ?? '—'} <span className="text-content-3 tabular-nums">· {l.unidades} u.</span></p>
                                        <p className="text-micro text-content-3 tabular-nums">{l.vence ? l.vence.slice(0, 7) : '—'}</p>
                                    </div>
                                )) : (
                                    <>
                                        <p>{f.lote ?? '—'}</p>
                                        <p className="text-micro text-content-3 tabular-nums">{f.vence ? f.vence.slice(0, 7) : (f.vence_pendiente ? 'la pone la sucursal' : '—')}</p>
                                    </>
                                )}
                            </DataCell>
                            <DataCell align="center">{sis ? <Badge size="sm" variant={sis.variant}>{sis.label}</Badge> : '—'}</DataCell>
                            <DataCell>
                                {f.cargado_por && (
                                    <span className="inline-flex items-center gap-1">
                                        <AvatarConEstado emp={{ id: f.cargado_por, name: f.cargado_por_nombre }} px={20} marco="" />
                                        {shortEmployeeName(f.cargado_por_nombre ?? '')}
                                    </span>
                                )}
                            </DataCell>
                        </DataRow>
                    );
                })}
            </DataTable>
        </div>
    );
}

/** «Llegó»: cuántas y con qué vencimiento. Si llega una parte, el resto sigue por llegar. */
function RecibirPendiente({ fila, guardando, onCancelar, onRecibir }) {
    const faltan = Number(fila.faltan);
    const [n, setN] = useState(String(faltan));
    const [v, setV] = useState({ vence: '', otros: [] });
    const llegan = Number(n) || 0;
    const mal = !llegan || llegan > faltan ? `Escribe cuántas llegaron, hasta ${faltan}.` : null;
    const r = fila.pide_vence ? vencesDeLoRecibido(llegan, v) : { falta: null, filas: [{ unidades: llegan }] };
    const falta = mal ?? r.falta;
    return (
        <div className="mt-2 flex flex-col gap-2">
            <div className="flex flex-wrap items-end gap-3">
                <PortalInput compact labelDenso label="Llegaron" inputMode="numeric" value={n} onChange={e => setN(e.target.value.replace(/[^\d]/g, ''))} />
                {fila.pide_vence && <VencesDeLoRecibido unidades={llegan} valor={v} onCambiar={setV} />}
            </div>
            {falta ? <p className="text-micro text-content-3">{falta}</p>
                : llegan < faltan && <p className="text-micro text-content-3">Quedan {faltan - llegan} por llegar.</p>}
            <div className="flex gap-1">
                <Button size="xs" loading={guardando} disabled={!!falta} onClick={() => onRecibir(r.filas)}>Confirmar</Button>
                <Button size="xs" variant="ghost" disabled={guardando} onClick={onCancelar}>Cancelar</Button>
            </div>
        </div>
    );
}

// Lo que el proveedor facturó y no mandó («Llegaron menos» al cargar). La
// factura entró completa; esto es la cuenta de lo que todavía se le espera.
// Si en vez de mandarlo manda la nota de crédito, se adjunta como en los
// erróneos y «Dar salida» la registra en el libro y descarga lo que faltó de
// Bodega (2026-11-04).
export function TabPorLlegar({ puedeEditar, busca }) {
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState('');
    const [guardando, setG] = useState(null);
    const [elegida, setEleg] = useState({});      // {id: nota}
    const [enPapel, setEnPapel] = useState(null); // id con el formulario abierto
    const [recibiendo, setRecib] = useState(null); // id que se está recibiendo
    const [confirmaSalida, setConfSal] = useState(null);
    const cargar = useCallback(async () => {
        const { filas: f, error: e } = await fetchPorLlegar();
        if (e) setError(e);
        setFilas(f);
    }, []);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);
    const accion = async (f, fn) => {
        setG(f.id); setError('');
        const { error: e } = await fn();
        setG(null);
        if (e) setError(e);
        cargar();
    };
    const marcar = (f, estado) => accion(f, () => marcarPorLlegar(f.id, estado));
    const darSalida = async (f) => {
        setG(f.id); setError('');
        const { resultado, error: e } = await darSalidaFaltante(f.id);
        setG(null); setConfSal(null);
        if (e) setError(e);
        else if (!resultado?.comprobado) setError('Se le dio salida, pero la existencia de Bodega no bajó lo esperado. Revísala.');
        cargar();
    };
    const vista = (filas ?? []).filter(f => !busca
        || tokenMatch(busca, f.producto ?? '', f.descripcion_proveedor ?? '', f.proveedor_nombre ?? '', f.numero_documento ?? ''));
    const abiertos = vista.filter(f => f.abierto);
    const monto = abiertos.reduce((t, f) => t + Number(f.monto || 0), 0);

    if (!filas) return <p className="text-label text-content-3">Cargando…</p>;
    return (
        <div className="space-y-3">
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            <Notice variant="info" icon={HelpCircle}>
                Lo que el proveedor cobró y no mandó. Se queda aquí hasta que llegue el producto o su nota de
                crédito. Con la nota, «Dar salida» la registra en el libro de compras y descarga de Bodega lo que faltó. A los {DIAS_PARA_RECLAMAR} días sin llegar se marca para reclamar.
                {abiertos.length > 0 && <> Pendiente: <b>{abiertos.length}</b> {abiertos.length === 1 ? 'producto' : 'productos'} · <b>{formatMoney(monto)}</b>.</>}
            </Notice>
            {confirmaSalida && (
                <ConfirmModal isOpen onClose={() => guardando !== confirmaSalida.id && setConfSal(null)} onConfirm={() => darSalida(confirmaSalida)}
                    isProcessing={guardando === confirmaSalida.id} isDestructive={false}
                    title="Dar salida"
                    message={`Se registra la nota de crédito ${confirmaSalida.nota_numero} en el libro de compras y se descargan ${Number(confirmaSalida.faltan)} unidades de «${confirmaSalida.producto ?? confirmaSalida.descripcion_proveedor}» de Bodega. No se puede deshacer.`}
                    confirmText="Dar salida" />
            )}
            {!vista.length && !error && <p className="text-label text-content-3">No hay nada por llegar.</p>}
            {vista.map(f => {
                const est = ESTADO_POR_LLEGAR[f.estado] ?? ESTADO_POR_LLEGAR.por_llegar;
                const viejo = f.estado === 'por_llegar' && f.dias >= DIAS_PARA_RECLAMAR;
                const esperando = f.estado === 'por_llegar' || f.estado === 'reclamar';
                const tieneNota = f.nota_credito_document_id || f.nota_papel_id;
                const opciones = (f.notas_candidatas ?? []).map(n => ({
                    value: String(n.id),
                    label: `${n.numero ?? n.id} · ${fechaNumerica(n.fecha)} · ${formatMoney(n.total)}${n.relacionada ? ' · de esta factura' : ''}`,
                }));
                const relacionada = (f.notas_candidatas ?? []).find(n => n.relacionada);
                const nota = elegida[f.id] ?? (relacionada ? String(relacionada.id) : '');
                return (
                    <div key={f.id} data-surface="card" className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="flex-1 min-w-[14rem]">
                                <p className="font-bold text-content">{f.producto ?? f.descripcion_proveedor}</p>
                                <p className="text-micro text-content-3">
                                    {f.proveedor_nombre} · {f.tipo_documento} {f.numero_documento?.slice(0, 8)} · {fechaNumerica(f.fecha_documento)} · hace {f.dias} días
                                    {f.erp_compra_id ? ` · compra ${f.erp_compra_id}` : ''}
                                </p>
                                <p className="text-label tabular-nums">
                                    Faltan <b>{Number(f.faltan)}</b> de {Number(f.unidades)} · {formatMoney(f.monto)}
                                </p>
                                {f.nota && <p className="text-micro text-warning-text font-bold mt-0.5">{f.nota}</p>}
                                {f.cambiado_por && !f.abierto && (
                                    <p className="text-micro text-content-3 inline-flex items-center gap-1">
                                        <AvatarConEstado emp={{ id: f.cambiado_por, name: f.cambiado_por_nombre }} px={20} marco="" />
                                        {shortEmployeeName(f.cambiado_por_nombre ?? '')} · {fechaNumerica(String(f.cambiado_at).slice(0, 10))}
                                    </p>
                                )}
                            </div>
                            <Badge size="sm" variant={viejo ? 'danger' : est.variant}>{viejo ? `${f.dias} días: reclamar` : est.label}</Badge>
                            {puedeEditar && esperando && (
                                <div className="flex gap-1 flex-wrap">
                                    <Button size="xs" loading={guardando === f.id} onClick={() => setRecib(f.id)}>Llegó</Button>
                                    {f.estado === 'por_llegar' && (
                                        <Button size="xs" variant="secondary" disabled={guardando === f.id} onClick={() => marcar(f, 'reclamar')}>Pedir nota de crédito</Button>
                                    )}
                                </div>
                            )}
                            {puedeEditar && f.estado === 'llego' && !f.recibido?.some(x => x.cambio) && (
                                <Button size="xs" variant="ghost" disabled={guardando === f.id} onClick={() => marcar(f, 'por_llegar')}>Deshacer</Button>
                            )}
                        </div>
                        {puedeEditar && esperando && recibiendo === f.id ? (
                            <RecibirPendiente fila={f} guardando={guardando === f.id} onCancelar={() => setRecib(null)}
                                onRecibir={async (filas) => { await accion(f, () => recibirPorLlegar(f.id, filas)); setRecib(null); }} />
                        ) : tieneNota ? (
                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                                <p className="text-micro text-content">
                                    Nota de crédito{f.nota_papel ? ' en papel' : ''}{' '}
                                    <b>{f.nota_papel?.serie ? `${f.nota_papel.serie} · ` : ''}{f.nota_numero}</b> · {fechaNumerica(f.nota_fecha)} · {formatMoney(f.nota_total)}
                                    {LIBRO_PAPEL[f.nota_papel?.estado] && (
                                        <span className={f.nota_papel.estado === 'registrada' ? 'text-content-3' : 'text-warning-text font-bold'}>
                                            {' · '}{LIBRO_PAPEL[f.nota_papel.estado]}{f.nota_papel.error ? `: ${f.nota_papel.error}` : ''}
                                        </span>
                                    )}
                                </p>
                                {puedeEditar && f.estado === 'con_nota' && (<>
                                    <Button size="xs" variant="ghost" disabled={guardando === f.id} onClick={() => accion(f, () => adjuntarNotaAFaltante(f.id, null))}>
                                        Quitar
                                    </Button>
                                    <Button size="xs" disabled={guardando === f.id} onClick={() => setConfSal(f)}>
                                        {guardando === f.id ? 'Dando salida…' : 'Dar salida'}
                                    </Button>
                                </>)}
                                {puedeEditar && f.estado === 'sin_verificar' && (
                                    <Button size="xs" loading={guardando === f.id} onClick={() => accion(f, () => comprobarSalidaFaltante(f.id))}>
                                        Comprobar
                                    </Button>
                                )}
                            </div>
                        ) : puedeEditar && esperando && enPapel === f.id ? (
                            <NotaEnPapel fila={f} adjuntar={adjuntarNotaEnPapelAFaltante}
                                onCancelar={() => setEnPapel(null)} onListo={() => { setEnPapel(null); cargar(); }} />
                        ) : puedeEditar && esperando && (<>
                            {opciones.length ? (
                                <div className="mt-2 flex items-center gap-2 flex-wrap">
                                    <div className="min-w-[16rem] flex-1 max-w-md">
                                        <LiquidSelect value={nota} onChange={v => setEleg(x => ({ ...x, [f.id]: v || '' }))}
                                            options={opciones} placeholder="Nota de crédito" ariaLabel="Nota de crédito" clearable={false} compact />
                                    </div>
                                    <Button size="xs" disabled={!nota || guardando === f.id} onClick={() => accion(f, () => adjuntarNotaAFaltante(f.id, nota))}>
                                        Adjuntar nota
                                    </Button>
                                </div>
                            ) : (
                                <p className="text-micro text-content-3 mt-2">Todavía no llega ninguna nota de crédito electrónica de este proveedor.</p>
                            )}
                            <Button size="xs" variant="ghost" icon={FileText} className="mt-1" onClick={() => setEnPapel(f.id)}>
                                La nota vino en papel
                            </Button>
                        </>)}
                    </div>
                );
            })}
        </div>
    );
}

/**
 * Las notas de crédito que el portal procesó solo (2026-12-10): lo que cuadró
 * exacto ya salió; aquí queda lo que una persona tiene que decidir.
 */
/** La factura que repone la nota (mismo proveedor y mismo total): se carga desde aquí. */
function ReposicionDeNota({ rep, puedeEditar, onAbrirFactura }) {
    if (!rep) return null;
    return (
        <div className="mt-2 flex items-center gap-2 flex-wrap">
            <p className="text-micro text-content flex-1 min-w-[12rem]">
                Factura que la repone: <b>{numeroCorto(rep.numero_control)}</b> · {fechaNumerica(rep.fecha_emision)} · {formatMoney(rep.monto_total)} · sin cargar
            </p>
            {puedeEditar && onAbrirFactura && (
                <Button size="xs" icon={PackagePlus} onClick={() => onAbrirFactura(Number(rep.id))}>Cargar factura</Button>
            )}
        </div>
    );
}

const TONO_DE_RENGLON = { cuadra: 'success', definido: 'brand', salio: 'success', faltante: 'neutral', espera: 'warning', elige: 'warning', entregado: 'success' };

/**
 * La revisión de una nota de crédito, con la forma de la carga de una compra
 * (2026-12-10, usuario: «al procesar quiero que salga así como en cargar, que
 * vea los productos … y que ahí mismo se debe definir y solventar»). Cada
 * producto con lo que dice la nota y con qué se cruza; lo que no cuadra se
 * define en su renglón. «Procesar nota» sólo con todo definido.
 */
function RevisionDeNota({ abierta, puedeEditar, onCerrar, onHecho, onAbrirFactura }) {
    const { nota, renglones, existencias, puedeTerminar } = abierta;
    const [decisiones, setDecisiones] = useState({});
    const [enviando, setEnviando] = useState(false);
    const [error, setError] = useState('');
    const [hecho, setHecho] = useState(null);      // el estado de la nota que devolvió el proceso
    const [enviada, setEnviada] = useState(false);
    const v = useMemo(() => revisionDeNota(hecho?.renglones ?? renglones, hecho ? {} : decisiones, hecho ? null : existencias),
        [hecho, renglones, existencias, decisiones]);
    const elegir = (item, clave) => setDecisiones((d) => ({ ...d, [item]: clave }));
    const procesar = async () => {
        setEnviando(true); setError('');
        const { resultado, error: e } = await procesarNotaDeCredito(nota.id, v.decisiones);
        setEnviando(false);
        if (e) { setError(e); return; }
        setEnviada(true);
        if (resultado?.pendiente) setError('Se está dando salida a los productos: en unos minutos termina sola.');
        if (resultado?.nota) setHecho(resultado.nota);
        onHecho?.();
    };
    const monto = Number(nota.monto_total) || 0;
    const iva = Number(nota.total_iva) || 0;
    const cuadraMonto = v.cuadra(nota);
    const percepcion = v.percepcion(nota);
    return (
        <LiquidModal open onClose={() => !enviando && onCerrar()} maxWidth="max-w-4xl" ariaLabel="Revisión de la nota de crédito">
            <LiquidModal.Header icono={FileText} tono="brand" onClose={() => !enviando && onCerrar()}
                titulo={`Nota de crédito ${numeroCorto(nota.numero_control)} · ${nota.proveedor ?? ''}`}
                subtitulo={hecho ? 'Procesada' : `${fechaNumerica(nota.fecha_emision)} · ${formatMoney(monto)}`} />
            <LiquidModal.Body>
                <div className="space-y-2">
                    {error && <Notice variant={hecho ? 'warning' : 'danger'} icon={AlertTriangle}>{error}</Notice>}
                    {hecho?.detalle && <Notice variant="warning" icon={AlertTriangle}>{hecho.detalle}</Notice>}
                    {v.filas.map(({ r, opciones, elegida, unidades, estado, cruce }) => (
                        <div key={r.item} data-surface="card" className="px-3 py-2.5">
                            <div className="flex items-start gap-3 flex-wrap">
                                <div className="flex-1 min-w-[14rem]">
                                    <p className="text-label font-black text-content">{r.descripcion}</p>
                                    <p className="text-micro text-content-3">
                                        {r.codigo ? `${r.codigo} · ` : ''}Lote {r.lote || '—'} · {Number(r.cant)} según la nota · {unidadesTxt(unidades)}
                                        {r.monto != null ? ` · ${formatMoney(r.monto)}` : ''}
                                    </p>
                                    {cruce && <p className="text-micro text-content mt-0.5">Vencidos: {cruce}</p>}
                                    {estado === 'elige' && r.motivo && <p className="text-micro text-warning-text font-bold mt-0.5">{r.motivo}</p>}
                                    {estado === 'espera' && <p className="text-micro text-warning-text font-bold mt-0.5">{pendienteDe(r)}</p>}
                                </div>
                                <Badge size="sm" variant={TONO_DE_RENGLON[estado]}>{ESTADO_DE_RENGLON[estado]}</Badge>
                            </div>
                            {opciones.length > 0 && !hecho && (
                                <div className="mt-2 flex items-start gap-2 flex-wrap">
                                    {opciones.map((o) => (
                                        <Button key={o.clave} size="xs" disabled={!puedeEditar || enviando}
                                            variant={elegida?.clave === o.clave ? 'primary' : 'secondary'}
                                            title={o.detalle || undefined}
                                            onClick={() => elegir(r.item, elegida?.clave === o.clave ? null : o.clave)}>
                                            {o.texto}{o.detalle ? ` · ${o.detalle}` : ''}
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <div className="flex items-center gap-3 flex-wrap w-full">
                    <div className="flex-1 min-w-[16rem] text-micro text-content-2">
                        <p><b className="text-content">{v.listos} de {v.total}</b> productos listos · salen <b className="text-content">{deDondeSale(v)}</b></p>
                        <p className={cuadraMonto ? '' : 'text-warning-text font-bold'}>
                            Total de la nota {formatMoney(monto)}{iva ? ` (IVA ${formatMoney(iva)}${percepcion ? ` · percepción ${formatMoney(percepcion)}` : ''})` : ''} · suma de los productos {formatMoney(v.suma)}{iva ? ' sin IVA' : ''}{cuadraMonto ? '' : ' (no cuadra)'}
                        </p>
                    </div>
                    {hecho ? (<>
                        {nota.reposicion && puedeEditar && onAbrirFactura && (
                            <Button icon={PackagePlus} onClick={() => { onCerrar(); onAbrirFactura(Number(nota.reposicion.id)); }}>
                                Cargar factura {numeroCorto(nota.reposicion.numero_control)}
                            </Button>
                        )}
                        <Button variant="secondary" onClick={onCerrar}>Cerrar</Button>
                    </>) : puedeEditar && puedeTerminar && (
                        <Button loading={enviando} disabled={!v.puedeProcesar || enviando || enviada} onClick={procesar}>
                            Procesar nota
                        </Button>
                    )}
                </div>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

function NotasDeCredito({ puedeEditar, onCambio, onAbrirFactura }) {
    const [notas, setNotas] = useState(null);
    const [sinProcesar, setSinProcesar] = useState([]);
    const [error, setError] = useState('');
    const [abriendo, setAbriendo] = useState(null);
    const [revision, setRevision] = useState(null);   // { nota, renglones, puedeTerminar }

    const cargar = useCallback(async () => {
        const [a, b] = await Promise.all([fetchNotasAutomaticas(), fetchNotasSinProcesar()]);
        if (a.error || b.error) setError(a.error || b.error);
        setNotas(a.notas);
        setSinProcesar(b.notas);
    }, []);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);

    // Una nota sin procesar (o que falló) se revisa con el cruce de ahora.
    const revisarNueva = async (nota) => {
        setAbriendo(nota.id); setError('');
        const { resultado, error: e } = await simularNotaDeCredito(nota.id);
        setAbriendo(null);
        if (e) { setError(e); return; }
        setRevision({ nota, renglones: resultado?.renglones ?? [], existencias: resultado?.existencias ?? null, puedeTerminar: true });
    };
    // Una que el proceso automático dejó con productos por definir se termina aquí.
    const revisarProcesada = (n) => setRevision({
        nota: { id: n.document_id, numero_control: n.numero_control, proveedor: n.proveedor, monto_total: n.monto_total, total_iva: n.total_iva,
                fecha_emision: n.fecha_emision, reposicion: n.reposicion },
        renglones: n.renglones ?? [], existencias: n.existencias ?? null,
        puedeTerminar: n.estado === 'procesada' && (Number(n.resueltos) < Number(n.total) || !!n.detalle),
    });

    if (!notas) return null;
    if (!notas.length && !sinProcesar.length) return null;
    return (
        <div className="space-y-2">
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            {revision && (
                <RevisionDeNota abierta={revision} puedeEditar={puedeEditar} onAbrirFactura={onAbrirFactura}
                    onCerrar={() => setRevision(null)} onHecho={() => { cargar(); onCambio?.(); }} />
            )}
            {sinProcesar.map(n => (
                <div key={`sp-${n.id}`} data-surface="card" className="px-3 py-2.5 flex items-center gap-2 flex-wrap">
                    <div className="flex-1 min-w-[14rem]">
                        <p className="text-label font-black text-content">Nota de crédito {numeroCorto(n.numero_control)} · {n.proveedor}</p>
                        <p className="text-micro text-content-3">{fechaNumerica(n.fecha_emision)} · {formatMoney(n.monto_total)} · sin procesar</p>
                    </div>
                    <Button size="xs" loading={abriendo === n.id} disabled={!!abriendo} onClick={() => revisarNueva(n)}>
                        {puedeEditar ? 'Procesar' : 'Ver'}
                    </Button>
                    <div className="basis-full"><ReposicionDeNota rep={n.reposicion} puedeEditar={puedeEditar} onAbrirFactura={onAbrirFactura} /></div>
                </div>
            ))}
            {notas.map(n => {
                const completa = n.resueltos === n.total;
                return (
                    <div key={n.document_id} data-surface="card" className="px-3 py-2.5">
                        <div className="flex items-start gap-3 flex-wrap">
                            <div className="flex-1 min-w-[14rem]">
                                <p className="text-label font-black text-content">Nota de crédito {numeroCorto(n.numero_control)} · {n.proveedor}</p>
                                <p className="text-micro text-content-3">{fechaNumerica(n.fecha_emision)} · {formatMoney(n.monto_total)}</p>
                                {n.detalle && <p className="text-micro text-warning-text font-bold mt-0.5">{n.detalle}</p>}
                            </div>
                            <Badge size="sm" variant={completa ? 'success' : n.estado === 'fallida' || n.estado === 'sin_verificar' ? 'danger' : 'warning'}>
                                {estadoDeNota(n)}
                            </Badge>
                        </div>
                        <ReposicionDeNota rep={n.reposicion} puedeEditar={puedeEditar} onAbrirFactura={onAbrirFactura} />
                        <div className="mt-2 flex items-center gap-2 flex-wrap">
                            {n.estado === 'fallida' ? (puedeEditar && (
                                <Button size="xs" loading={abriendo === n.document_id} disabled={!!abriendo}
                                    onClick={() => revisarNueva({ id: n.document_id, numero_control: n.numero_control, proveedor: n.proveedor,
                                        monto_total: n.monto_total, total_iva: n.total_iva, fecha_emision: n.fecha_emision, reposicion: n.reposicion })}>
                                    Procesar otra vez
                                </Button>
                            )) : (
                                <Button size="xs" variant={completa ? 'secondary' : 'primary'} onClick={() => revisarProcesada(n)}>
                                    {completa || !puedeEditar ? 'Ver productos' : 'Revisar y terminar'}
                                </Button>
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

/**
 * Lo que Bodega ya le entregó al proveedor y espera su nota (2026-12-11). Ya
 * salió del inventario; cuando llega la nota, la revisión lo reconoce y no saca
 * nada más.
 */
function EntregasAlProveedor() {
    const [entregas, setEntregas] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => { fetchEntregasPendientes().then(r => { setEntregas(r.entregas); setError(r.error ?? ''); }); }, []);
    if (error) return <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>;
    if (!entregas?.length) return null;
    return (
        <div className="space-y-2">
            <p className="text-caption font-black text-content-2 uppercase tracking-widest px-1">Entregado al proveedor · esperando nota</p>
            {entregas.map(e => {
                const viejo = Number(e.dias) >= DIAS_ENTREGA_SIN_NOTA;
                return (
                    <div key={e.id} data-surface="card" className="px-3 py-2.5 flex items-start gap-3 flex-wrap">
                        <div className="flex-1 min-w-[14rem]">
                            <p className="text-label font-black text-content">{e.descripcion}</p>
                            <p className="text-micro text-content-3">{e.proveedor} · {textoDeEntrega(e)}</p>
                        </div>
                        <Badge size="sm" variant={viejo ? 'danger' : 'warning'}>{viejo ? 'Reclamar la nota' : 'Esperando nota'}</Badge>
                    </div>
                );
            })}
        </div>
    );
}

export function TabErroneos({ puedeEditar, onAbrirFactura }) {
    const [filas, setFilas]   = useState(null);
    const [error, setError]   = useState('');
    const [elegida, setEleg]  = useState({});   // {id: nota}
    const [guardando, setG]   = useState(null);
    const [enPapel, setEnPapel] = useState(null);   // id del renglón con el formulario abierto

    // El error de la LISTA no borra el de una acción: «Dar salida» avisaba y
    // la recarga que venía detrás lo dejaba en blanco.
    const cargar = useCallback(async () => {
        const { filas: f, error: e } = await fetchErroneos();
        if (e) setError(e);
        setFilas(f);
    }, []);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);

    const adjuntar = async (fila, nota) => {
        setG(fila.id);
        const { error: e } = await adjuntarNotaDeCredito(fila.id, nota);
        setG(null);
        if (e) { setError(e === 'FORBIDDEN' ? 'No tienes permiso para adjuntar la nota.' : e); return; }
        useStaff.getState().appendAuditLog(nota ? 'COMPRA_ERRONEO_NOTA_ADJUNTA' : 'COMPRA_ERRONEO_NOTA_QUITADA', String(fila.id), {
            nota, descripcion: fila.descripcion, proveedor: fila.emisor_nombre,
        });
        cargar();
    };
    const [confirmaSalida, setConfSal] = useState(null);
    // «No era error» (2026-11-09): lo marcaron como error del proveedor y era el
    // producto correcto. Vuelve de vencidos al estante y sale de la lista.
    const [confirmaDeshacer, setConfDes] = useState(null);
    const deshacer = async (fila) => {
        setG(fila.id); setError('');
        const { error: e } = await deshacerErroneo(fila.id);
        setG(null); setConfDes(null);
        if (e) setError(e);
        cargar();
    };
    const conSistema = async (fila, fn) => {
        setG(fila.id); setError('');
        const { error: e } = await fn(fila.id);
        setG(null);
        if (e) setError(e);
        cargar();
    };
    const darSalida = async (fila) => {
        setG(fila.id); setError('');
        const { resultado, error: e } = await darSalidaErroneo(fila.id);
        setG(null); setConfSal(null);
        if (e) setError(e);
        else if (!resultado?.comprobado) setError('Se le dio salida, pero la existencia de vencidos no bajó lo esperado. Revísala.');
        cargar();
    };

    if (!filas) return <p className="text-label text-content-3">Cargando…</p>;
    return (
        <div className="space-y-3">
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            <Notice variant="info" icon={HelpCircle}>
                Lo que un proveedor mandó por error. Entra con su compra, pasa a Bodega de vencidos y espera la nota de
                crédito. Si no está en el catálogo, en Bodega sale como «PRODUCTO ERRONEO DE PROVEEDOR». Aquí ves qué era.
            </Notice>
            <NotasDeCredito puedeEditar={puedeEditar} onCambio={cargar} onAbrirFactura={onAbrirFactura} />
            <EntregasAlProveedor />
            {!filas.length && !error && <p className="text-label text-content-3">No hay productos erróneos.</p>}
            {confirmaSalida && (
                <ConfirmModal isOpen onClose={() => guardando !== confirmaSalida.id && setConfSal(null)} onConfirm={() => darSalida(confirmaSalida)}
                    isProcessing={guardando === confirmaSalida.id} isDestructive={false}
                    title="Dar salida"
                    message={`Se registra la nota de crédito ${confirmaSalida.nota_numero} en el libro de compras y se descargan ${Number(confirmaSalida.unidades)} unidades de «${confirmaSalida.descripcion}» de Bodega de vencidos. No se puede deshacer.`}
                    confirmText="Dar salida" />
            )}
            {confirmaDeshacer && (
                <ConfirmModal isOpen onClose={() => guardando !== confirmaDeshacer.id && setConfDes(null)} onConfirm={() => deshacer(confirmaDeshacer)}
                    isProcessing={guardando === confirmaDeshacer.id} isDestructive={false}
                    title="No era error"
                    message={`${Number(confirmaDeshacer.unidades)} ${Number(confirmaDeshacer.unidades) === 1 ? 'unidad' : 'unidades'} de «${confirmaDeshacer.descripcion}» vuelven de Bodega de vencidos al estante y el producto sale de esta lista. La compra no cambia.`}
                    confirmText="Devolver al estante" />
            )}
            {filas.map(f => {
                const est = ESTADO_ERRONEO[f.estado] ?? ESTADO_ERRONEO.por_mover;
                const opciones = (f.notas_candidatas ?? []).map(n => ({
                    value: String(n.id),
                    label: `${n.numero ?? n.id} · ${fechaNumerica(n.fecha)} · ${formatMoney(n.total)}${n.relacionada ? ' · de esta factura' : ''}`,
                }));
                // Se propone sólo la nota que dice corregir ESTA factura; otra
                // del mismo proveedor se elige a mano.
                const relacionada = (f.notas_candidatas ?? []).find(n => n.relacionada);
                const nota = elegida[f.id] ?? (relacionada ? String(relacionada.id) : '');
                return (
                    <div key={f.id} data-surface="card" className="px-3 py-2.5">
                        <div className="flex items-start gap-3 flex-wrap">
                            <div className="flex-1 min-w-[14rem]">
                                <p className="text-label font-black text-content flex items-center gap-2 flex-wrap">
                                    {f.descripcion}
                                    <Badge variant={f.motivo ? 'info' : 'warning'} size="sm">
                                        {f.motivo ? `A vencidos · ${f.motivo}` : 'Error del proveedor'}
                                    </Badge>
                                </p>
                                <p className="text-micro text-content-3">
                                    {Number(f.unidades)} {Number(f.unidades) === 1 ? 'unidad' : 'unidades'} · {f.emisor_nombre} · factura {f.factura} ({fechaNumerica(f.factura_fecha)})
                                    {f.erp_compra_id ? ` · compra ${f.erp_compra_id}` : ''}
                                    {f.es_generico ? ' · en Bodega como PRODUCTO ERRONEO DE PROVEEDOR' : ''}
                                </p>
                                <p className="text-micro text-content-3 flex items-center gap-1 mt-0.5">
                                    <AvatarConEstado emp={{ id: f.marcado_por, name: f.marcado_nombre }} px={20} marco="" />
                                    {shortEmployeeName(f.marcado_nombre ?? '')} · {fechaNumerica(f.created_at)}
                                    {f.erp_traslado_id ? ` · traslado ${f.erp_traslado_id}` : ''}
                                </p>
                                {f.nota && <p className="text-micro text-warning font-bold mt-0.5">{f.nota}</p>}
                                {/* El traslado a vencidos salió pero no se comprobó (o se recibió a
                                    mano): se le pregunta al sistema antes de poder darle salida. */}
                                {puedeEditar && !f.en_vencidos_at && f.erp_traslado_id && !['salio', 'saliendo', 'sin_verificar'].includes(f.estado) && (
                                    <Button size="xs" variant="ghost" className="mt-1" loading={guardando === f.id}
                                        onClick={() => conSistema(f, erroneoYaEnVencidos)}>
                                        Ya se recibió en vencidos
                                    </Button>
                                )}
                            </div>
                            <div className="text-right shrink-0">
                                <p className="text-label font-black text-content tabular-nums">
                                    {Number(f.unidades)} u · {formatMoney(Number(f.unidades) * Number(f.costo_unitario))}
                                </p>
                                <Badge variant={est.variant} size="sm">{est.label}</Badge>
                            </div>
                        </div>
                        {(f.nota_credito_document_id || f.nota_papel_id) ? (
                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                                <p className="text-micro text-content">
                                    Nota de crédito{f.nota_papel ? ' en papel' : ''}{' '}
                                    <b>{f.nota_papel?.serie ? `${f.nota_papel.serie} · ` : ''}{f.nota_numero}</b> · {fechaNumerica(f.nota_fecha)} · {formatMoney(f.nota_total)}
                                    {LIBRO_PAPEL[f.nota_papel?.estado] && (
                                        <span className={f.nota_papel.estado === 'registrada' ? 'text-content-3' : 'text-warning-text font-bold'}>
                                            {' · '}{LIBRO_PAPEL[f.nota_papel.estado]}{f.nota_papel.error ? `: ${f.nota_papel.error}` : ''}
                                        </span>
                                    )}
                                </p>
                                {puedeEditar && f.estado === 'con_nota' && (
                                    <Button size="xs" variant="ghost" disabled={guardando === f.id} onClick={() => adjuntar(f, null)}>
                                        Quitar
                                    </Button>
                                )}
                                {puedeEditar && f.estado === 'con_nota' && f.en_vencidos_at && (
                                    <Button size="xs" disabled={guardando === f.id} onClick={() => setConfSal(f)}>
                                        {guardando === f.id ? 'Dando salida…' : 'Dar salida'}
                                    </Button>
                                )}
                                {puedeEditar && f.estado === 'sin_verificar' && (
                                    <Button size="xs" loading={guardando === f.id} onClick={() => conSistema(f, comprobarSalidaErroneo)}>
                                        Comprobar
                                    </Button>
                                )}
                            </div>
                        ) : puedeEditar && enPapel === f.id ? (
                            <NotaEnPapel fila={f} onCancelar={() => setEnPapel(null)} onListo={() => { setEnPapel(null); cargar(); }} />
                        ) : puedeEditar && (<>
                            {opciones.length ? (
                                <div className="mt-2 flex items-center gap-2 flex-wrap">
                                    <div className="min-w-[16rem] flex-1 max-w-md">
                                        <LiquidSelect value={nota} onChange={v => setEleg(x => ({ ...x, [f.id]: v || '' }))}
                                            options={opciones} placeholder="Nota de crédito" ariaLabel="Nota de crédito" clearable={false} compact />
                                    </div>
                                    <Button size="xs" disabled={!nota || guardando === f.id} onClick={() => adjuntar(f, nota)}>
                                        Adjuntar nota
                                    </Button>
                                </div>
                            ) : (
                                <p className="text-micro text-content-3 mt-2">Todavía no llega ninguna nota de crédito electrónica de este proveedor.</p>
                            )}
                            <Button size="xs" variant="ghost" icon={FileText} className="mt-1" onClick={() => setEnPapel(f.id)}>
                                La nota vino en papel
                            </Button>
                            {f.estado === 'en_vencidos' && f.en_vencidos_at && !f.motivo && (
                                <Button size="xs" variant="ghost" icon={Undo2} className="mt-1" disabled={guardando === f.id} onClick={() => setConfDes(f)}>
                                    No era error
                                </Button>
                            )}
                        </>)}
                    </div>
                );
            })}
        </div>
    );
}

export function TabPorConfirmar({ puedeEditar, busca = '' }) {
    const [filas, setFilas]   = useState(null);
    const [error, setError]   = useState('');
    const [estado, setEstado] = useState('pendientes');
    const [barriendo, setBarr] = useState(null);   // texto de progreso
    const [buscando, setBusc] = useState(null);    // id del renglón abierto
    const [guardando, setG]   = useState(null);
    const [pagina, setPagina] = useState(1);
    const [porPagina, setPorPagina] = useState(PAGE_SIZE_OPTIONS[0]);

    // La búsqueda va a la base (filtra antes del tope de 500); se espera a que
    // se deje de escribir, y una respuesta vieja no pisa a la nueva.
    const [buscaQ, setBuscaQ] = useState(busca.trim());
    useEffect(() => {
        const t = setTimeout(() => setBuscaQ(busca.trim()), 300);
        return () => clearTimeout(t);
    }, [busca]);
    const pedido = useRef(0);
    const cargar = useCallback(async () => {
        const n = ++pedido.current;
        const { filas: f, error: e } = await fetchProductosPorConfirmar(estado, buscaQ);
        if (n !== pedido.current) return;
        setError(mensajeSiHay(e, ''));
        setFilas(f);
    }, [estado, buscaQ]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- el filtro cambió, la página vieja ya no existe
    useEffect(() => { setPagina(1); }, [busca, estado]);

    // Leer los documentos de a tandas hasta que no quede ninguno **o hasta que
    // una tanda no avance**: un archivo ilegible no se marca leído, así que
    // sin ese segundo freno el bucle no terminaría nunca.
    const barrer = async () => {
        setError(''); setBarr('Leyendo las facturas…');
        for (let vuelta = 0; vuelta < 30; vuelta++) {
            const { resultado, error: e } = await barrerDocumentos({ dias: 90, tanda: 40 });
            if (e) { setError(e); break; }
            setBarr(`Leídos ${resultado.leidos} · quedan ${resultado.restantes}`);
            if (resultado.leidos === 0 || resultado.restantes === 0) break;
        }
        setBarr(null);
        await cargar();
    };

    const confirmar = async (fila, producto) => {
        setG(fila.id);
        const { error: e } = await confirmarProducto(fila.emisor_nit, fila.llave, producto.id, {
            proveedor: fila.proveedor, producto: producto.nombre, renglones: fila.renglones,
        });
        setG(null);
        if (e) { setError(e); return; }
        setBusc(null);
        await cargar();
    };

    // Un clic. No pregunta por qué: eran dos decisiones por cada flete, que es
    // justo lo que uno quiere sacarse de encima rápido. Se sigue sabiendo quién
    // y cuándo —la base lo guarda y acá queda en la bitácora—, y lo apartado se
    // revisa con el filtro «No son productos», no leyendo motivos.
    const apartar = async (fila) => {
        setG(fila.id);
        const { error: e } = await apartarRenglon(fila.id, false, {
            proveedor: fila.proveedor, codigo: fila.codigo_proveedor,
            descripcion: fila.descripcion, renglones: fila.renglones,
        });
        setG(null);
        if (e) { setError(e); return; }
        await cargar();
    };

    // Ya vienen filtradas por la base.
    const visibles = useMemo(() => filas ?? [], [filas]);

    // El recorte por estado lo hace la base, así que lo que hay en `filas` ES
    // lo que se está mirando: contar otra cosa acá sería contar dos veces con
    // criterios distintos. El salteo sólo tiene sentido en «Sin resolver», donde
    // la lista puede traer algo que se acaba de confirmar sin recargar.
    const totales = useMemo(() => {
        const t = { preguntas: 0, renglones: 0, sinCandidato: 0 };
        for (const f of filas ?? []) {
            if (estado === 'pendientes' && (f.resuelto || f.ignorado)) continue;
            t.preguntas++;
            t.renglones += Number(f.renglones || 0);
            if (!f.sugerido_product_id) t.sinCandidato++;
        }
        return t;
    }, [filas, estado]);

    const totalPaginas = Math.ceil(visibles.length / porPagina);
    const enPantalla = useMemo(
        () => visibles.slice((pagina - 1) * porPagina, pagina * porPagina),
        [visibles, pagina, porPagina]);

    return (<>
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            <CarrilCards className="flex-1" ariaLabel="Resumen de lo que falta confirmar" fallo={error && !filas?.length}>
                <StatCard icon={RESUMEN[estado].icon} label={RESUMEN[estado].label}
                    value={totales.preguntas} sub="productos distintos"
                    loading={filas === null} tono="brand" />
                <StatCard icon={Layers} label="Productos de la factura" value={totales.renglones}
                    sub={RESUMEN[estado].renglones} loading={filas === null} tono="brand" />
                {/* «Sin candidato» sólo dice algo de lo que falta contestar. En
                    los otros estados sería un número que nadie va a accionar. */}
                {estado === 'pendientes' && (
                    <StatCard icon={HelpCircle} label="Sin candidato" value={totales.sinCandidato}
                        sub="hay que buscarlos a mano" loading={filas === null} tono="warning"
                        valueCls={totales.sinCandidato ? 'text-warning-text' : 'text-content'} />
                )}
            </CarrilCards>

            {/* «Actualizar lista» es una acción de la vista, así que va DENTRO
                de la píldora (§17): las acciones son descriptores y no JSX
                porque el mismo botón se dibuja distinto en la píldora de
                escritorio y en el clúster táctil. Suelto al lado quedaba fuera
                de ese contrato — y en el teléfono, fuera del clúster.
                El descriptor no tiene `loading`, así que el avance del barrido
                se cuenta abajo en su propio aviso y acá sólo se deshabilita: un
                rótulo que cambia por tanda re-mide la píldora en cada vuelta. */}
            <div className="flex justify-end min-w-0">
                <FilterBar onClear={() => setEstado('pendientes')} activeCount={estado !== 'pendientes' ? 1 : 0}
                    acciones={[{
                        key: 'barrer', icon: RefreshCw, label: 'Actualizar lista',
                        disabled: !!barriendo, onClick: barrer,
                    }]}>
                    <FilterBar.Section active={estado !== 'pendientes'}
                        onClear={() => setEstado('pendientes')} label="estado">
                        <div style={{ width: '160px' }}>
                            <LiquidSelect value={estado} onChange={v => setEstado(v || 'pendientes')}
                                options={ESTADOS} icon={ListChecks} compact bare clearable={false} />
                        </div>
                    </FilterBar.Section>
                </FilterBar>
            </div>
        </div>

        {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}

        {barriendo && <Notice variant="info" icon={RefreshCw} compact>{barriendo}</Notice>}

        {estado === 'apartados' ? (
            <Notice variant="info" icon={EyeOff} compact>
                Lo que alguien marcó como <b>que no es un producto</b>, como un flete, un servicio o un
                descuento. Si fue un error, o si el producto ya existe, toca <b>Devolver a la lista</b>.
            </Notice>
        ) : (
            <Notice variant="info" icon={ListChecks} compact>
                Cada fila es <b>un producto de un proveedor</b>. Al confirmarla se resuelven todas las facturas
                donde aparece, las de hoy y las que vengan. Primero van las que más destraban. Si la lista se ve
                corta o vieja, toca <b>Actualizar lista</b>.
            </Notice>
        )}

        <div className="flex flex-col gap-2">
            {filas === null && <p className="text-label text-content-3">Cargando…</p>}
            {filas !== null && visibles.length === 0 && !error && (
                estado === 'apartados' ? (
                    <Notice variant="info" icon={EyeOff}>
                        Nadie apartó nada todavía. Aquí aparece lo que se marque como <b>que no es un producto</b>.
                    </Notice>
                ) : estado === 'resueltos' ? (
                    <Notice variant="info" icon={BookMarked}>
                        Todavía no hay productos confirmados. Los que confirmes quedan aquí, y aquí los puedes corregir.
                    </Notice>
                ) : (
                    <Notice variant="success" icon={CheckCircle2}>
                        Sin productos por confirmar. Si acaban de llegar facturas nuevas,
                        toca <b>Actualizar lista</b>.
                    </Notice>
                )
            )}
            {enPantalla.map((f) => {
                const o = ORIGEN[f.sugerido_origen] ?? null;
                const Icono = o?.icon ?? HelpCircle;
                return (
                    <div key={f.id} data-surface="card"
                        className={`px-3 py-2.5 ${f.ignorado ? 'opacity-60' : ''}`}>
                        <div className="flex items-start gap-3 flex-wrap">
                            <div className="flex-1 min-w-[16rem]">
                                <p className="text-label font-black text-content">
                                    {f.sugerido_nombre ?? 'Sin candidato'}
                                </p>
                                <p className="text-micro text-content-3">
                                    {f.descripcion}
                                </p>
                                <p className="text-micro text-content-3">
                                    {f.proveedor}
                                    {f.codigo_proveedor && <> · código <span className="font-mono">{f.codigo_proveedor}</span></>}
                                </p>
                            </div>
                            <div className="text-right shrink-0">
                                <p className="text-label font-black text-content tabular-nums">
                                    {plural(f.renglones, 'vez', 'veces')}
                                </p>
                                <p className="text-micro text-content-3">
                                    en {plural(f.documentos, 'factura', 'facturas')}
                                    {' · '}{Number(f.unidades ?? 0)} unidades
                                </p>
                            </div>
                            <div className="shrink-0 flex items-center gap-2 flex-wrap">
                                {f.ignorado && <Badge variant="neutral" size="sm">Apartado</Badge>}
                                {f.resuelto && <Badge variant="success" size="sm">Confirmado</Badge>}
                                {!f.resuelto && !f.ignorado && o && (
                                    <Badge variant={o.variant} size="sm">
                                        <Icono size={11} className="mr-1 inline" />
                                        {o.label}
                                        {f.sugerido_origen === 'parecido' && f.sugerido_similitud != null
                                            && ` · ${Math.round(f.sugerido_similitud * 100)}%`}
                                    </Badge>
                                )}
                                {puedeEditar && !f.resuelto && !f.ignorado && (<>
                                    {f.sugerido_product_id && (
                                        <Button size="xs" loading={guardando === f.id}
                                            onClick={() => confirmar(f, { id: f.sugerido_product_id, nombre: f.sugerido_nombre })}>
                                            Es correcto
                                        </Button>
                                    )}
                                    <Button size="xs" variant="ghost"
                                        onClick={() => setBusc(buscando === f.id ? null : f.id)}>
                                        {f.sugerido_product_id ? 'Es otro' : 'Elegir'}
                                    </Button>
                                    <Button size="xs" variant="ghost" icon={EyeOff}
                                        loading={guardando === f.id}
                                        onClick={() => apartar(f)}>
                                        No es un producto
                                    </Button>
                                </>)}
                                {/* Una confirmación equivocada tiene que poder
                                    corregirse desde donde se hizo: el
                                    diccionario se sobrescribe, pero si la
                                    pantalla esconde el botón, el único camino
                                    es la base de datos. */}
                                {puedeEditar && f.resuelto && (
                                    <Button size="xs" variant="ghost"
                                        onClick={() => setBusc(buscando === f.id ? null : f.id)}>
                                        Es otro
                                    </Button>
                                )}
                                {puedeEditar && f.ignorado && (
                                    <Button size="xs" variant="ghost" loading={guardando === f.id}
                                        onClick={async () => {
                                            setG(f.id);
                                            const { error: e } = await apartarRenglon(f.id, true,
                                                { proveedor: f.proveedor, codigo: f.codigo_proveedor });
                                            setG(null);
                                            if (e) { setError(e); return; }
                                            await cargar();
                                        }}>
                                        Devolver a la lista
                                    </Button>
                                )}
                            </div>
                        </div>

                        {buscando === f.id && (
                            <BuscadorProducto
                                onElegir={(prod) => confirmar(f, prod)}
                                onCancelar={() => setBusc(null)} />
                        )}

                    </div>
                );
            })}
        </div>

        <TablePagination
            page={pagina} totalPages={totalPaginas} onPageChange={setPagina}
            pageSize={porPagina} onPageSizeChange={setPorPagina}
            total={filas?.length ?? 0} filteredTotal={visibles.length}
            unit="productos" />
    </>);
}

/* ─── Factura en papel (2026-10-30) ─────────────────────────────────────────
 * Proveedores que no mandan DTE (La Constancia): se copia el papel y de ahí en
 * adelante es la misma carga — revisión, envío, verificación. Usuario,
 * 2026-10-29: «que se pueda llenar a mano si no hay QR/foto». */

const TIPOS_PAPEL = [
    { value: 'CCF', label: 'Crédito fiscal' },
    { value: 'COF', label: 'Factura' },
    { value: 'FSE', label: 'Sujeto excluido' },
];
const RENGLON_VACIO = { codigo: '', descripcion: '', cantidad: '', importe: '', exento: false };
const PAPEL_VACIO = { proveedor_nit: '', tipo_doc: 'CCF', numero: '', serie: '', fecha: '', total: '', renglones: [{ ...RENGLON_VACIO }] };

export function FacturaEnPapel({ inicial, onCerrar, onGuardada }) {
    const clave = `factura-en-papel:${inicial?.id ?? 'nueva'}`;
    const [f, setF] = useState(() => loadDraft(clave)?.f ?? (inicial ? {
        id: inicial.id, proveedor_nit: inicial.proveedor_nit, tipo_doc: inicial.tipo_doc, numero: inicial.numero,
        serie: inicial.serie ?? '', fecha: inicial.fecha_emision, total: String(inicial.total),
        renglones: (inicial.renglones ?? []).map(r => ({
            codigo: r.codigo ?? '', descripcion: r.descripcion, cantidad: String(r.cantidad),
            importe: String(r.importe), exento: !!r.exento,
        })),
    } : PAPEL_VACIO));
    const [proveedores, setProv] = useState(null);
    const [guardando, setG] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => { saveDraft(clave, { f }); }, [clave, f]);
    useEffect(() => {
        let vivo = true;
        fetchProveedoresParaPapel().then(({ proveedores: p, error: e }) => {
            if (!vivo) return;
            setProv(p);
            if (e) setError(e);
        });
        return () => { vivo = false; };
    }, []);

    const poner = (campo, valor) => setF(x => ({ ...x, [campo]: valor }));
    const ponerRenglon = (i, campo, valor) => setF(x => ({
        ...x, renglones: x.renglones.map((r, k) => (k === i ? { ...r, [campo]: valor } : r)),
    }));
    const agregar = () => setF(x => ({ ...x, renglones: [...x.renglones, { ...RENGLON_VACIO }] }));
    const quitar = (i) => setF(x => ({ ...x, renglones: x.renglones.filter((_, k) => k !== i) }));

    // La suma de lo escrito, para que la persona la compare con el papel antes
    // de seguir. En crédito fiscal el importe va sin IVA: se le suma el 13 % a
    // lo gravado (la percepción, si la hay, la agrega la revisión).
    const { estimado, total, descuadre } = sumaDeFacturaEnPapel(f);

    const guardar = async () => {
        setG(true); setError('');
        const { manualId, error: e } = await guardarFacturaEnPapel({
            ...f, numero: f.numero.trim(), total: Number(f.total),
            renglones: f.renglones.map(r => ({
                codigo: r.codigo, descripcion: r.descripcion, cantidad: Number(r.cantidad),
                importe: Number(r.importe), exento: r.exento,
            })),
        });
        setG(false);
        if (e) { setError(e); return; }
        clearDraft(clave);
        onGuardada(manualId);
    };

    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-4xl" ariaLabel="Factura en papel">
            <LiquidModal.Header icono={FileText} tono="brand" onClose={onCerrar}
                titulo={inicial ? 'Corregir factura en papel' : 'Factura en papel'}
                subtitulo="Para proveedores que no mandan factura electrónica. Copia el papel tal como viene." />
            <LiquidModal.Body>
                <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
                    <div className="md:col-span-4">
                        <label className={rotuloCampo('text-content-3')}>Proveedor</label>
                        <LiquidSelect ariaLabel="Proveedor" value={f.proveedor_nit} onChange={v => poner('proveedor_nit', v || '')}
                            placeholder={proveedores ? '¿De quién es la factura?' : 'Cargando proveedores…'}
                            options={(proveedores ?? []).map(p => ({ value: p.nit, label: p.nombre }))}
                            isLoading={!proveedores} />
                    </div>
                    <div className="md:col-span-2">
                        <PortalInput label="Fecha de la factura" type="date" value={f.fecha} onChange={e => poner('fecha', e.target.value)} />
                    </div>
                    <div className="md:col-span-2">
                        <SegmentedControl size="sm" label="Tipo" value={f.tipo_doc} onChange={v => poner('tipo_doc', v)} options={TIPOS_PAPEL} />
                    </div>
                    <div className="md:col-span-1">
                        <PortalInput label="Serie" value={f.serie} onChange={e => poner('serie', e.target.value)} placeholder="Opcional" />
                    </div>
                    <div className="md:col-span-2">
                        <PortalInput label="Número" value={f.numero} onChange={e => poner('numero', e.target.value)} placeholder="Como sale en el papel" />
                    </div>
                    <div className="md:col-span-1">
                        <PortalInput label="Total" prefix="$" inputMode="decimal" maskType="DECIMAL" value={f.total} onChange={e => poner('total', e.target.value)} />
                    </div>
                </div>

                <p className="mt-5 mb-2 text-caption font-black text-content-2 uppercase tracking-widest">
                    Productos · el importe de cada uno{f.tipo_doc === 'COF' ? ', con IVA' : ', sin IVA'}, como en el papel
                </p>
                <div className="flex flex-col gap-2">
                    {f.renglones.map((r, i) => (
                        <div key={i} data-surface="card" className="px-3 py-2 grid grid-cols-2 md:grid-cols-12 gap-2 items-end">
                            <div className="col-span-2 md:col-span-5">
                                <PortalInput compact labelDenso label="Descripción" value={r.descripcion}
                                    onChange={e => ponerRenglon(i, 'descripcion', e.target.value)} />
                            </div>
                            <div className="md:col-span-2">
                                <PortalInput compact labelDenso label="Código" value={r.codigo} placeholder="Opcional"
                                    onChange={e => ponerRenglon(i, 'codigo', e.target.value)} />
                            </div>
                            <div className="md:col-span-1">
                                <PortalInput compact labelDenso label="Cant." type="number" min="0" value={r.cantidad}
                                    onChange={e => ponerRenglon(i, 'cantidad', e.target.value)} />
                            </div>
                            <div className="md:col-span-3">
                                <PortalInput compact labelDenso label="Importe" prefix="$" inputMode="decimal" maskType="DECIMAL" value={r.importe}
                                    onChange={e => ponerRenglon(i, 'importe', e.target.value)} />
                            </div>
                            <div className="col-span-2 md:col-span-1 flex items-center justify-between gap-1 min-h-[var(--tap-min)]">
                                <Checkbox size="sm" label="Exento" checked={r.exento} onChange={() => ponerRenglon(i, 'exento', !r.exento)} />
                                {f.renglones.length > 1 && (
                                    <Button size="xs" variant="ghost" iconOnly icon={Trash2} title="Quitar producto" onClick={() => quitar(i)} />
                                )}
                            </div>
                        </div>
                    ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <Button size="sm" variant="ghost" icon={Plus} onClick={agregar}>Otro producto</Button>
                    <p className={`text-label tabular-nums ${descuadre ? 'text-warning-text font-bold' : 'text-content-2'}`}>
                        Suma de los productos{f.tipo_doc === 'CCF' ? ' con IVA' : ''}: {formatMoney(estimado)}
                        {descuadre && ` · el papel dice ${formatMoney(total)}. Revisa`}
                    </p>
                </div>
                {error && <Notice variant="danger" icon={AlertTriangle} className="mt-3">{error}</Notice>}
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <div className="flex items-center gap-2 w-full flex-wrap">
                    <p className="text-micro text-content-3 flex-1 min-w-[12rem]">
                        Al guardar se abre la carga. Ahí eliges los productos, el lote y el vencimiento.
                    </p>
                    <Button size="sm" variant="ghost" onClick={onCerrar}>Cerrar</Button>
                    <Button size="sm" loading={guardando} onClick={guardar}>Guardar y seguir</Button>
                </div>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

/* ─── Subir PDF de compra (2026-12-09) ──────────────────────────────────────
 * Facturas electrónicas que llegaron sin JSON. Del PDF se lee el código de
 * generación y el documento se trae del Ministerio de Hacienda
 * (`traer-compra-de-hacienda`): queda igual que si hubiera llegado por correo
 * y aparece en «Facturas». Usuario: «solo leer el número de dte y …
 * consultarla en consultaDteRecibidos». Se mandan de a una, a propósito: la
 * cuenta de Hacienda no tiene que ver ráfagas. Si Hacienda no la tiene, es de
 * papel: se ofrece el formulario.
 *
 * Foto y QR (2026-12-18, usuario: «que permita jpg?, que permite escanear el
 * qr a través del teléfono?»). El QR impreso trae el MISMO código —es la
 * consulta pública de Hacienda con `codGen`—, así que basta para traerla:
 * una foto se lee buscando el QR (`leerQrDeFoto`), y el botón «Escanear QR»
 * lo lee en vivo, o desde el teléfono cuando se está en la computadora (el
 * mismo traspaso del carné de dependiente). De una foto no se guarda nada: el
 * impreso que se guarda sigue siendo el PDF. */

const RESULTADO = {
    traida:        { variant: 'success', texto: 'Lista para cargar' },
    ya_estaba:     { variant: 'neutral', texto: 'Ya estaba en el portal' },
    no_esta:       { variant: 'warning', texto: 'El Ministerio de Hacienda no la tiene' },
    anulado:       { variant: 'danger',  texto: 'Está anulada' },
    otro_receptor: { variant: 'danger',  texto: 'No es una compra de la empresa' },
    sin_codigo:    { variant: 'warning', texto: 'No se encontró el código en el PDF' },
    sin_qr:        { variant: 'warning', texto: 'No se leyó el QR en la foto' },
    qr_ajeno:      { variant: 'warning', texto: 'Ese QR no es de una factura electrónica' },
    error:         { variant: 'danger',  texto: 'No se pudo traer' },
};

const aBase64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
};

const esImagen = (a) => /^image\//.test(a?.type ?? '') || /\.(jpe?g|png|heic|heif|webp)$/i.test(a?.name ?? '');

export function SubirPdfDeCompra({ onCerrar, onTraidas, onAbrir, onEscribirPapel }) {
    const [filas, setFilas] = useState([]);   // { id, nombre, estado, detalle }
    const [codigo, setCodigo] = useState('');
    const [trabajando, setTrab] = useState(false);
    const [escaneando, setEscaneando] = useState(false);
    const [captura, setCaptura] = useState(null);   // el QR para el teléfono
    const [aviso, setAviso] = useState(null);
    const esTactil = useCoarsePointer();
    // Sin cámara en vivo (la vista web de una app) el lector no abre: ahí el
    // camino es la foto, que el campo de archivo ya ofrece en el teléfono.
    const enVivo = hayCamaraEnVivo();
    const cola = useRef(Promise.resolve());
    const traidas = useRef(0);
    // Cuando la cola queda vacía y lo último fue una factura traída, se abre
    // de una para cargarla. Si se subieron varias, se espera a la última.
    const enCola = useRef(0);
    const paraAbrir = useRef(null);

    const poner = (id, cambio) => setFilas(fs => fs.map(f => (f.id === id ? { ...f, ...cambio } : f)));

    // Una a la vez: cada archivo espera al anterior.
    const encolar = (trabajo) => {
        setTrab(true);
        enCola.current += 1;
        cola.current = cola.current.then(trabajo).catch(() => {}).finally(() => {
            enCola.current -= 1;
            if (enCola.current > 0) return;
            setTrab(false);
            const id = paraAbrir.current;
            paraAbrir.current = null;
            if (id && onAbrir) onAbrir(id);
        });
    };

    const traer = async (id, cod, pdfBase64, archivo) => {
        const r = await traerCompraDeHacienda({ codigo: cod, pdfBase64, archivo });
        if (r.error) { poner(id, { estado: 'error', detalle: r.error }); return; }
        if (r.estado === 'traida') { traidas.current += 1; paraAbrir.current = r.document_id ?? null; }
        poner(id, {
            estado: r.estado, documentId: r.document_id ?? null,
            detalle: [r.proveedor, r.estado === 'anulado' && r.estado_mh ? `MH: ${r.estado_mh}` : null,
                r.total != null ? formatMoney(r.total) : null,
                r.productos ? `${r.productos} productos` : null].filter(Boolean).join(' · '),
        });
    };

    // El texto de un QR (escaneado aquí o desde el teléfono).
    const desdeQr = (texto, nombre) => {
        const cod = codigoGeneracionDeTexto(texto);
        const id = `${Date.now()}-qr`;
        if (!cod) {
            setFilas(fs => [{ id, nombre, estado: 'qr_ajeno' }, ...fs]);
            return;
        }
        setFilas(fs => [{ id, nombre, estado: 'consultando', detalle: cod }, ...fs]);
        encolar(() => traer(id, cod, null, null));
    };

    const alElegir = (archivo) => {
        if (!archivo) return;
        const id = `${Date.now()}-${archivo.name}`;
        setFilas(fs => [{ id, nombre: archivo.name, estado: 'leyendo' }, ...fs]);
        encolar(async () => {
            if (esImagen(archivo)) {
                try {
                    const { leerQrDeFoto } = await import('@plataforma/leerQrDeFoto');
                    const texto = await leerQrDeFoto(archivo);
                    if (!texto) {
                        poner(id, { estado: 'sin_qr', detalle: 'Tómala de cerca, con el QR nítido y sin reflejo, o escribe el código.' });
                        return;
                    }
                    const cod = codigoGeneracionDeTexto(texto);
                    if (!cod) { poner(id, { estado: 'qr_ajeno' }); return; }
                    poner(id, { estado: 'consultando', detalle: cod });
                    await traer(id, cod, null, null);
                } catch (e) {
                    poner(id, { estado: 'error', detalle: mensajeAmigable(e, 'No se pudo abrir la foto.') });
                }
                return;
            }
            try {
                const buf = await archivo.arrayBuffer();
                const { extractCodigoGeneracionFromPdfBytes } = await import('@nucleo/utils/dtePdfCodigo');
                const cod = await extractCodigoGeneracionFromPdfBytes(buf);
                if (!cod) { poner(id, { estado: 'sin_codigo' }); return; }
                poner(id, { estado: 'consultando', detalle: cod });
                await traer(id, cod, aBase64(buf), archivo.name);
            } catch (e) {
                poner(id, { estado: 'error', detalle: mensajeAmigable(e, 'No se pudo leer el PDF.') });
            }
        });
    };

    const porCodigo = () => {
        const cod = codigo.trim();
        if (!cod) return;
        const id = `${Date.now()}-codigo`;
        setCodigo('');
        setFilas(fs => [{ id, nombre: cod.toUpperCase(), estado: 'consultando' }, ...fs]);
        encolar(() => traer(id, cod, null, null));
    };

    // Desde la computadora: el teléfono escanea el QR y manda lo que leyó.
    const pedirAlTelefono = useCallback(async () => {
        setAviso(null);
        try {
            const { abrirCaptura } = await traspaso();
            const r = await abrirCaptura(null, 'qr');
            if (!r.ok) { setAviso(r.motivo); return; }
            setCaptura(r);
        } catch {
            setAviso('No se pudo abrir el código. Revisa tu conexión e intenta de nuevo.');
        }
    }, []);

    useEffect(() => {
        if (!captura?.id) return undefined;
        let vivo = true;
        let dejarDeEscuchar = null;
        (async () => {
            const { esperarTexto } = await traspaso();
            if (!vivo) return;
            dejarDeEscuchar = esperarTexto(captura.id, (texto) => {
                setCaptura(null);
                desdeQr(texto, 'QR desde el teléfono');
            });
        })();
        return () => { vivo = false; dejarDeEscuchar?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `desdeQr` lee la cola del momento
    }, [captura?.id]);

    const cerrar = () => { if (traidas.current) onTraidas?.(); onCerrar(); };

    return (
        <LiquidModal open onClose={cerrar} maxWidth="max-w-2xl" ariaLabel="Subir factura de compra">
            <LiquidModal.Header icono={FileUp} tono="brand" onClose={cerrar}
                titulo="Subir factura de compra"
                subtitulo="Para facturas electrónicas que llegaron sin JSON. El portal la trae del Ministerio de Hacienda." />
            <LiquidModal.Body>
                {/* Sin el QR de foto del campo ni su editor: aquí sólo importa
                    leer el QR, y para eso están los botones de abajo, que
                    mandan lo LEÍDO y no una foto reducida. */}
                <FileField label="PDF o foto de la factura" accept="application/pdf,image/*" maxSizeMB={10} file={null}
                    conTelefono={false} conEditor={false}
                    onChange={alElegir} hint="Elige el PDF, o una foto donde se vea el QR. Puedes subir otra en cuanto termine la anterior." />
                {(enVivo || !esTactil) && (
                    <div className="mt-3 flex flex-wrap gap-2">
                        {enVivo && (
                            <Button size="sm" variant="secondary" icon={QrCode} disabled={!!captura}
                                onClick={() => { setAviso(null); setEscaneando(true); }}>
                                Escanear QR
                            </Button>
                        )}
                        {/* Sólo en la computadora: en el teléfono la cámara ya está aquí. */}
                        {!esTactil && (
                            <Button size="sm" variant="secondary" icon={Smartphone} disabled={!!captura}
                                onClick={pedirAlTelefono}>
                                {captura ? 'Esperando el teléfono…' : 'Escanear con el teléfono'}
                            </Button>
                        )}
                    </div>
                )}
                {aviso && <Notice variant="warning" className="mt-3">{aviso}</Notice>}
                <div className="mt-3 flex items-end gap-2">
                    <div className="flex-1 min-w-0">
                        <PortalInput label="O escribe el código de generación" value={codigo}
                            placeholder="00000000-0000-0000-0000-000000000000"
                            onChange={e => setCodigo(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') porCodigo(); }} />
                    </div>
                    <Button size="sm" variant="secondary" icon={Search} disabled={!codigo.trim()} onClick={porCodigo}>Buscar</Button>
                </div>

                {filas.length > 0 && (
                    <div className="mt-4 flex flex-col gap-2">
                        {filas.map(f => {
                            const r = RESULTADO[f.estado];
                            return (
                                <div key={f.id} data-surface="card" className="px-3 py-2 flex items-center gap-3">
                                    <div className="flex-1 min-w-0">
                                        <p className="text-label font-bold text-content truncate">{f.nombre}</p>
                                        {f.detalle && <p className="text-caption text-content-3 truncate">{f.detalle}</p>}
                                    </div>
                                    {r
                                        ? <Badge size="sm" variant={r.variant}>{r.texto}</Badge>
                                        : <Badge size="sm" variant="neutral">{f.estado === 'leyendo' ? 'Leyendo…' : 'Consultando…'}</Badge>}
                                    {(f.estado === 'traida' || f.estado === 'ya_estaba') && f.documentId && onAbrir && !trabajando && (
                                        <Button size="xs" variant="ghost" icon={PackagePlus} onClick={() => onAbrir(f.documentId)}>
                                            Cargar
                                        </Button>
                                    )}
                                    {(f.estado === 'no_esta' || f.estado === 'sin_codigo' || f.estado === 'qr_ajeno') && onEscribirPapel && (
                                        <Button size="xs" variant="ghost" icon={FileText} onClick={() => { cerrar(); onEscribirPapel(); }}>
                                            Factura en papel
                                        </Button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {escaneando && (
                    <Suspense fallback={null}>
                        <LectorDeCodigo abierto formatos="qr" titulo="Escanear el QR de la factura"
                            onCerrar={() => setEscaneando(false)}
                            onLeer={(texto) => { setEscaneando(false); desdeQr(texto, 'QR escaneado'); }} />
                    </Suspense>
                )}
                {captura && (
                    <Suspense fallback={null}>
                        <DialogoDeCaptura captura={captura} etiqueta="la factura" modo="qr"
                            alCerrar={() => setCaptura(null)} alRenovar={pedirAlTelefono} />
                    </Suspense>
                )}
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <div className="flex items-center gap-2 w-full">
                    <p className="text-micro text-content-3 flex-1">
                        Las que quedan listas aparecen en «Facturas» para cargarlas.
                    </p>
                    <Button size="sm" loading={trabajando} onClick={cerrar}>Listo</Button>
                </div>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
