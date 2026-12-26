import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    AlertTriangle, Archive, ArchiveRestore, ArrowLeft, CalendarCog, CalendarX2, Check, CheckCircle2, ChevronRight, ClipboardList, PackageMinus, PackagePlus, Pencil, Plus, Stethoscope, Trash2, Truck, X,
} from 'lucide-react';
import ListRow from '../../components/common/ListRow';
import AvisoParecidos from '../../components/common/AvisoParecidos';
import FotosDeEvidencia from '../../components/common/FotosDeEvidencia';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import SegmentedControl from '../../components/common/SegmentedControl';
import LanzadorSolicitud, { PieModal, EncabezadoModal } from './LanzadorSolicitud';
import PortalInput from '../../components/common/PortalInput';
import PortalTextarea from '../../components/common/PortalTextarea';
import SearchInput from '../../components/common/SearchInput';
import { EmptyState, SkeletonText, LoadingState } from '../../components/common/StateViews';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import useBorrador from '@nucleo/hooks/useBorrador';
import {
    buscarConExistencia, buscarEnCatalogo, fetchPresentaciones, fetchLotesDeProducto,
    fetchPerecederos, insertMovimientoInventario, fetchSucursalEnConteo, corregirLotesDeCaja, fetchProveedoresParaEntrega,
} from '@nucleo/data/inventoryMovements';
import { LOTE_DE_CAJA_VACIO } from '@nucleo/utils/loteDeCaja';
import { fetchExigenciasDe } from '@nucleo/data/traslados';
import CampoMesAnio from '../../components/common/CampoMesAnio';
import LoteDeLaCaja from '../traslados/LoteDeLaCaja';
import { diasEntre, fechaNumerica, hoySV } from '@nucleo/utils/fecha';
import { supervisorQueResuelve } from '@nucleo/utils/aprobadorOperativo';
import { OPERACIONES_AJUSTE, operacionesDeAjuste, pideProveedor, MOTIVOS_AJUSTE, fotoDeAjuste, BUCKET_EVIDENCIA, MAX_FOTOS_AJUSTE, problemasDeLinea, llevaControlDeLote, solicitudDeAjuste, causaObligatoria, topeDeLinea, cajaQuePide, lotesParaDescargar, puedeTraerOtroLote, repartirEnLotes, tieneAreaDeVencidos, ubicacionDeAjuste } from '@nucleo/utils/ajusteInventario';
import { subirArchivo } from '@nucleo/utils/storageFiles';
import Notice from '../../components/common/Notice';
import PasarAVencidosBodega from './PasarAVencidosBodega';
import CorregirLoteSala from './CorregirLoteSala';
import IconoEnCaja from '../../components/common/IconoEnCaja';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
// Widget «Ajuste de Inventario».
//
// Sigue la forma del widget de Facturación: primero se elige QUÉ se va a hacer
// —una columna de tarjetas, no tres desplegables apilados— y recién después se
// arma la solicitud, con su encabezado, su vuelta atrás y su botón al pie.
//
// La solicitud no mueve nada: la crea, Supervisión la aprueba y recién ahí se
// aplica, con la existencia releída en ese momento.
//
// ── Lo que cada línea necesita, medido y no supuesto (2026-08-06) ──────────
//   · CON control de lote: la descarga ELIGE un lote existente; la carga elige
//     uno o agrega nuevo con su fecha. La identidad de un lote es número +
//     fecha: hay productos con dos lotes del mismo número y vencimientos
//     distintos, y son existencias separadas.
//   · Perecedero sin control de lote: la carga pide fecha; el lote va vacío a
//     propósito — ponerle un número le inventa un lote que no debería existir.
//   · Ninguno de los dos: ni lote ni fecha.
//
// Quién lleva control de lote NO se puede deducir de acá: `es_antibiotico`
// acertó 49 de 52 productos probados. Se ofrece el selector cuando el producto
// tiene lotes, y quien decide de verdad es el sistema de origen al aplicar.

// ── ⏳ POR AHORA EL VENCIMIENTO NO DECIDE NADA ACÁ (2026-08-07) ────────────
// «Descargar por vencimiento» nació armando sola la lista de lo que vencía en la
// sala, con un plazo (ya vencidos / 30 / 60 / 90 días) para acotarla. Se quitó a
// pedido del usuario: «que no importe cuándo vence, por ahora; así que no quiero
// listado de producto, solo selector de producto».
//
// Hoy la operación es idéntica a las otras cuatro —se busca el producto, se
// arma la línea— y lo único que la distingue es el concepto con el que sale el
// movimiento. La fecha sigue viajando en la línea; lo que ya no hace es ELEGIR
// qué se ofrece.
//
// ⏳ CUÁNDO VOLVER A ESTO: cuando el portal tenga facturación. El motivo es el
// mismo que ya está escrito en `PedirTrasladoModal` para el aviso de
// vencimiento: la fecha sola no aconseja nada. «Vence en tres meses» no dice si
// es un problema sin saber cuánto rota — una caja que vence en tres meses y sale
// en dos semanas está bien; una que vence en seis y no se mueve, no. Esa cuenta
// necesita la venta, y `product_stock_params.velocity` ya la calcula para el
// MIN/MAX. Con eso, la lista propuesta vuelve a tener sentido: no «lo que vence»
// sino «lo que vence y no te va a dar tiempo de vender».
//
// Lo que se borró y habría que rehacer: el efecto que llamaba a
// `fetchLotesPorVencer` (sigue existiendo en `data/inventoryMovements.js`, con
// su `TOPE_LISTA`), el selector de plazo, y el prellenado del compositor con la
// cantidad/lote/fecha de la fila vencida. La baldosa del tablero SÍ sigue
// contando las líneas vencidas (hoy dentro de `contarPorVencer`, junto con los
// tramos de 7 y 30 días de la franja): ese número no depende de nada de esto y
// sigue siendo cierto.
// Las operaciones salen del núcleo (`utils/ajusteInventario`); acá sólo se les
// pone su ícono y su color de pantalla.
const ESTILO_OPERACION = {
    'VENCIMIENTO':     { icon: CalendarX2,    color: 'text-danger-text',  bg: 'bg-danger/10 border-danger/30',   iconBg: 'bg-danger/10' },
    'DESCARTE':        { icon: Trash2,        color: 'text-warning-text', bg: 'bg-warning/10 border-warning/20', iconBg: 'bg-warning/10' },
    'PRODUCTO DAÑADO': { icon: AlertTriangle, color: 'text-chart-6-text', bg: 'bg-chart-6/10 border-chart-6/30', iconBg: 'bg-chart-6/10' },
    'CONSUMO INTERNO': { icon: Stethoscope,   color: 'text-chart-3-text', bg: 'bg-chart-3/10 border-chart-3/30', iconBg: 'bg-chart-3/10' },
    'CARGA':           { icon: PackagePlus,   color: 'text-success-text', bg: 'bg-success/10 border-success/30', iconBg: 'bg-success/10' },
    'ENTREGA PROVEEDOR': { icon: Truck,       color: 'text-chart-4-text', bg: 'bg-chart-4/10 border-chart-4/30', iconBg: 'bg-chart-4/10' },
};
const OPERACIONES = OPERACIONES_AJUSTE.map(o => ({ ...o, ...ESTILO_OPERACION[o.key] }));

// ── El motivo, para las operaciones donde «descargar» no dice nada ──────────
// «Descargar por descarte» y «Descargar por consumo interno» son cajones: lo
// que hay que poder contar después es POR QUÉ. Escrito a mano en el campo libre
// cada quien lo dice distinto ("cruce", "x cruce", "mal conteo") y no se puede
// agrupar; con una lista, sí — y el campo libre queda para el detalle, que es
// lo que de verdad hace falta leer una por una.
//
// «Otro» está a propósito: sin él la gente elige cualquiera con tal de seguir,
// y eso ensucia la lista entera. Al elegirlo, el detalle pasa a ser obligatorio.
//
// Vencimiento, daño y carga no llevan motivo: el motivo ES la operación.
const MOTIVOS = MOTIVOS_AJUSTE;

// La foto sólo se pide donde se puede ver algo: un producto roto se muestra.
// Un descuadre no se fotografía, y pedirla ahí sería un trámite vacío.
const MAX_FOTOS = MAX_FOTOS_AJUSTE;

// Quién resuelve: SIEMPRE Supervisión — `supervisorQueResuelve` (utils/aprobadorOperativo).
const findTargetEmployee = supervisorQueResuelve;

const fmtFecha = (d) => fechaNumerica(d, { anio: 'corto', vacio: null });

function diasHasta(fecha) {
    if (!fecha) return null;
    return diasEntre(hoySV(), fecha);
}

const LOTE_NUEVO = '__nuevo__';
let contador = 0;

/** La etiqueta de un lote en el selector; lo sin lote asignado se nombra así. */
const rotuloLote = (x) => (x.sinAsignar
    ? 'Sin lote asignado'
    : `${x.lote}${x.vence ? ` · ${fmtFecha(x.vence)}` : ''}`);

/* El vencimiento de una carga se pide como MES y año (2026-11-13, pedido del
 * usuario): el empaque no imprime el día. Viaja como el día 1 de ese mes; lo
 * que todavía no es un mes completo pasa tal cual y `problemasDeLinea` lo
 * marca como faltante. */
function VenceMesAnio({ label = 'Vence', value, onChange }) {
    const mes = /^(\d{4}-\d{2})-\d{2}$/.exec(String(value || ''))?.[1] ?? String(value || '');
    return (
        <CampoMesAnio
            label={label} placeholder="MM/AAAA" compact value={mes} desde={hoySV().slice(0, 7)}
            onChange={v => onChange(/^\d{4}-\d{2}$/.test(String(v)) ? `${v}-01` : String(v ?? ''))}
        />
    );
}

// `problemasDeLinea` y `llevaControlDeLote` viven en `utils/ajusteInventario.js`
// desde que la app pide ajustes: una sola definición para las dos pantallas.

/* ─── Paso 1 · qué se va a hacer ──────────────────────────────────────────── */
function SelectorOperacion({ operaciones = OPERACIONES, onSelect, onAVencidos, onAlEstante, onCorregirLote }) {
    return (
        <div className="flex flex-col gap-3 flex-1 min-h-0">
            <p className="text-caption font-black text-content-2 uppercase tracking-widest px-1 shrink-0">
                Tipo de movimiento
            </p>
            <div className="flex flex-col gap-2 flex-1 overflow-y-auto overscroll-contain -mx-1 px-1 py-0.5 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                {operaciones.map(({ key, icon: Icon, label, desc, color, bg, iconBg }) => (
                    <button
                        key={key}
                        onClick={() => onSelect(key)}
                        className={`w-full flex items-center gap-3 p-3 rounded-2xl border text-left hover:translate-y-[var(--lift-hover)] transition-all ${bg}`}
                    >
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${iconBg}`}>
                            <Icon size={15} strokeWidth={2} className={color} />
                        </div>
                        <div className="flex-1 min-w-0">
                            <p className={`text-body-sm font-black ${color}`}>{label}</p>
                            <p className="text-caption text-content-3 mt-0.5">{desc}</p>
                        </div>
                        <ChevronRight size={13} strokeWidth={2.5} className="text-content-3 shrink-0" />
                    </button>
                ))}
                {/* Directo, sin aprobación (CorregirLoteSala): no cambia unidades. */}
                {onCorregirLote && (
                    <button
                        onClick={onCorregirLote}
                        className="w-full flex items-center gap-3 p-3 rounded-2xl border text-left hover:translate-y-[var(--lift-hover)] transition-all bg-brand/10 border-brand/30"
                    >
                        <IconoEnCaja tamano="sm" tono="brand" className="flex-shrink-0">
                            <CalendarCog size={15} strokeWidth={2} />
                        </IconoEnCaja>
                        <div className="flex-1 min-w-0">
                            <p className="text-body-sm font-black text-brand-text">Corregir lote o vencimiento</p>
                            <p className="text-caption text-content-3 mt-0.5">Las mismas unidades, con el lote o la fecha correcta. Sin aprobación</p>
                        </div>
                        <ChevronRight size={13} strokeWidth={2.5} className="text-content-3 shrink-0" />
                    </button>
                )}
                {/* Sólo Bodega, y directo: no es una solicitud (PasarAVencidosBodega). */}
                {onAVencidos && (
                    <button
                        onClick={onAVencidos}
                        className="w-full flex items-center gap-3 p-3 rounded-2xl border text-left hover:translate-y-[var(--lift-hover)] transition-all bg-danger/10 border-danger/30"
                    >
                        <IconoEnCaja tamano="sm" tono="danger" className="flex-shrink-0">
                            <Archive size={15} strokeWidth={2} />
                        </IconoEnCaja>
                        <div className="flex-1 min-w-0">
                            <p className="text-body-sm font-black text-danger-text">Enviar a bodega de vencidos</p>
                            <p className="text-caption text-content-3 mt-0.5">Lo que no se puede vender. Sin aprobación</p>
                        </div>
                        <ChevronRight size={13} strokeWidth={2.5} className="text-content-3 shrink-0" />
                    </button>
                )}
                {/* El camino inverso: lo de vencidos que se puede vender. */}
                {onAlEstante && (
                    <button
                        onClick={onAlEstante}
                        className="w-full flex items-center gap-3 p-3 rounded-2xl border text-left hover:translate-y-[var(--lift-hover)] transition-all bg-success/10 border-success/30"
                    >
                        <IconoEnCaja tamano="sm" tono="success" className="flex-shrink-0">
                            <ArchiveRestore size={15} strokeWidth={2} />
                        </IconoEnCaja>
                        <div className="flex-1 min-w-0">
                            <p className="text-body-sm font-black text-success-text">Devolver a bodega</p>
                            <p className="text-caption text-content-3 mt-0.5">De bodega de vencidos, para volver a venderlo</p>
                        </div>
                        <ChevronRight size={13} strokeWidth={2.5} className="text-content-3 shrink-0" />
                    </button>
                )}
            </div>
        </div>
    );
}

/* ─── Encabezado del armado ───────────────────────────────────────────────── */
// Va DENTRO del encabezado del modal (ranura `EncabezadoModal`), no debajo.
// Reportado el 2026-08-07: «no me gusta el doble encabezado que crea, hazlo uno
// solo». Reemplaza al de la puerta mientras hay una operación elegida, y al
// volver atrás reaparece aquél. Lo dibuja el canónico: acá sólo van los datos.
const TONO_DE_OPERACION = { 'VENCIMIENTO': 'danger', 'DESCARTE': 'warning', 'PRODUCTO DAÑADO': 'warning', 'CARGA': 'success' };

export function FormularioAjuste({ erpSucursalId, branchId, branchName, erpUbicacionId, selectorSucursal, onHecho }) {
    const { user, hasPermission } = useAuth();
    // Bodega (erp 6) pasa a vencidos directo; lo hace quien carga compras.
    const [aVencidos, setAVencidos] = useState(null);   // null | 'a_vencidos' | 'al_estante'
    const [corrigiendoLote, setCorrigiendoLote] = useState(false);
    const puedeAVencidos = Number(erpSucursalId) === 6 && hasPermission('cargar_compra', 'can_edit');
    const employees = useStaffStore(s => s.employees);

    const [opKey, setOpKey] = useState(null);      // null = paso 1
    // Bodega descarta también desde su ÁREA DE VENCIDOS (2026-12-02): lo
    // vencido se aparta primero ahí, y descartarlo desde la existencia normal
    // restaba de lo que se vende. Una solicitud sale de UN solo lugar.
    const [desdeVencidos, setDesdeVencidos] = useState(false);
    const [busqueda, setBusqueda] = useState('');

    const [candidatos, setCandidatos] = useState([]);
    const [sonParecidos, setSonParecidos] = useState(false);
    const [cargando,   setCargando]   = useState(false);

    const [lineas, setLineas] = useState([]);
    const [presPorProducto, setPresPorProducto] = useState(new Map());
    const [lotesPorProducto, setLotesPorProducto] = useState(new Map());
    // Cuántas unidades tiene la sala de cada producto, contadas sobre TODAS sus
    // filas del inventario (las trae `fetchLotesDeProducto`). No sale de los
    // candidatos: el buscador deja una fila por producto.
    const unidadesPorProducto = useRef(new Map());
    // Lo sin lote asignado y si hay fecha, por producto (ver `cajaQuePide`).
    const extraPorProducto = useRef(new Map());
    const [perecederos, setPerecederos] = useState(new Set());

    const [causa, setCausa]       = useState('');
    const [motivo, setMotivo]     = useState('');
    // «Entregar al proveedor» (sólo Bodega): a quién se le entregó.
    const [proveedor, setProveedor] = useState(null);   // { nit, nombre } | null
    const [proveedores, setProveedores] = useState([]);
    const [fotos, setFotos]       = useState([]);   // File[] sin subir todavía
    const [subiendo, setSubiendo] = useState(false);

    // ── Mientras la sala cuenta, no se mueve lo que se está contando ─────
    // Desde el 2026-10-15 el freno es por PRODUCTO: un conteo cíclico lleva una
    // parte del catálogo, y trabar la sala entera frenaba productos que nadie
    // contaba. `enConteo.en_conteo` sigue diciendo «la sala ENTERA está
    // frenada» (un conteo abierto que todavía no tiene renglones);
    // `enConteo.productos` son los que no se pueden agregar.
    // La regla la aplica el trigger `frenar_ajuste_si_hay_conteo_abierto`: el
    // alta es un INSERT directo contra `approval_requests`, así que la pantalla
    // no puede ser la guarda. Lo que SÍ le toca a la pantalla es decirlo antes
    // — buscar productos, cargar lotes y escribir la causa para que rebote al
    // enviar es trabajo perdido, y un freno que llega al final es el que enseña
    // a buscarle la vuelta.
    const [enConteo, setEnConteo] = useState(null);
    useEffect(() => {
        let vivo = true;
        setEnConteo(null);
        fetchSucursalEnConteo(branchId).then((r) => { if (vivo) setEnConteo(r); });
        return () => { vivo = false; };
    }, [branchId]);
    const enElConteo = useMemo(() => new Set(enConteo?.productos ?? []), [enConteo]);
    const [enviando, setEnviando] = useState(false);
    const [error, setError]       = useState('');
    const [listo, setListo]       = useState(false);
    // «Agregar» o «En la solicitud». El banco necesitaba ser un lugar, no una
    // franja apretada entre el buscador y los resultados.
    const [pestana, setPestana]   = useState('agregar');
    // Qué línea de la solicitud está abierta para editar. Una sola a la vez: el
    // punto de colapsarlas es que la solicitud entre de un vistazo, y dos
    // abiertas ya devuelven la pantalla al estado que se quería dejar atrás.
    const [editandoId, setEditandoId] = useState(null);

    // ── El compositor: buscar, completar, agregar. Y el siguiente ─────────
    // Reportado: «al agregar un producto a la solicitud, ¿por qué pone cantidad?
    // me puso 7 solo». Ese 7 era la EXISTENCIA de la sala, prellenada como si
    // fuera lo que se quiere mover. En una carga no tiene ninguna relación con
    // lo que entra, y en una descarga es el tope, no la respuesta: aceptarla sin
    // mirar descarga la sala entera. Sale, y el campo arranca vacío.
    //
    // Y el flujo pedido es el que ya se estaba usando a la fuerza: «busco el
    // producto, agrego cantidad y lote, y lo agrego, luego el siguiente». Antes
    // tocar un resultado empujaba una línea a medio llenar a la otra pestaña,
    // así que agregar tres productos eran tres viajes de ida y vuelta entre
    // «Agregar» y «En la solicitud» — y el banco pasó a ser el lugar donde se
    // llenan los datos en vez de donde se revisa lo ya armado.
    //
    // `borrador` es la línea mientras se arma; `lotesBorrador` sus lotes
    // (`null` = todavía se están pidiendo, que es distinto de «no tiene»).
    const [borrador,      setBorrador]      = useState(null);
    const [lotesBorrador, setLotesBorrador] = useState(null);
    const [ultimo,        setUltimo]        = useState('');
    const buscadorRef = useRef(null);
    // Cada apertura lleva su número: si se abre otro producto mientras los lotes
    // del anterior siguen viajando, la respuesta vieja no puede pisar al nuevo.
    const pedidoLotes = useRef(0);

    const op = OPERACIONES.find(o => o.key === opKey) ?? null;
    const opsDeSucursal = useMemo(() => {
        const keys = new Set(operacionesDeAjuste(erpSucursalId).map(o => o.key));
        return OPERACIONES.filter(o => keys.has(o.key));
    }, [erpSucursalId]);
    const conProveedor = pideProveedor(opKey);
    useEffect(() => {
        if (!conProveedor || proveedores.length) return;
        let vivo = true;
        fetchProveedoresParaEntrega().then(({ proveedores: ps }) => { if (vivo) setProveedores(ps); });
        return () => { vivo = false; };
    }, [conProveedor, proveedores.length]);
    const esCarga = op?.movimiento === 'CARGA';
    const motivos = MOTIVOS[opKey] ?? null;
    const textoFoto = fotoDeAjuste(opKey, motivo, { erpSucursalId });
    const pideFoto = !!textoFoto;
    const conAreaDeVencidos = !esCarga && tieneAreaDeVencidos(erpSucursalId);
    const deVencidos = conAreaDeVencidos && desdeVencidos;
    // De dónde sale: la ubicación de operación o la del área de vencidos.
    const ubicacion = deVencidos ? ubicacionDeAjuste(erpSucursalId, { desdeVencidos: true }) : erpUbicacionId;
    // Si se cambia a un motivo que no pide foto, las ya tomadas no viajan
    // escondidas en la solicitud.
    useEffect(() => { if (!pideFoto && fotos.length) setFotos([]); }, [pideFoto, fotos.length]);

    const volver = useCallback(() => {
        setOpKey(null); setLineas([]); setCausa(''); setBusqueda(''); setError('');
        setMotivo(''); setFotos([]); setPestana('agregar'); setProveedor(null);
        setBorrador(null); setLotesBorrador(null); setUltimo('');
        setDesdeVencidos(false);
    }, []);

    // Cambiar de dónde sale vacía lo armado: los lotes de un lugar no son los
    // del otro, y una solicitud no puede mezclar los dos.
    const cambiarOrigen = useCallback((v) => {
        const sig = v === 'vencidos';
        if (sig === desdeVencidos) return;
        pedidoLotes.current++;
        setDesdeVencidos(sig);
        setLineas([]); setCandidatos([]); setBusqueda('');
        setBorrador(null); setLotesBorrador(null); setUltimo('');
        setLotesPorProducto(new Map());
        unidadesPorProducto.current = new Map();
        extraPorProducto.current = new Map();
        setPestana('agregar');
    }, [desdeVencidos]);

    useEffect(() => { volver(); }, [erpSucursalId, volver]);

    /* ── El ajuste se guarda solo mientras se arma ───────────────────────────
     *
     * Es el formulario más largo del tablero: la operación, los renglones con su
     * presentación y su lote, la causa y el motivo escrito. Armar un descarte de
     * varios productos son minutos, y la sesión de los cargos de sala se cierra
     * sola a los 5 minutos — hasta ahora se perdía entero, sin dejar rastro.
     *
     * La clave lleva la SALA adentro: el mismo widget sirve a varias, y un
     * borrador de Salud 4 repoblando el ajuste de Bodega cargaría producto en la
     * sala equivocada.
     *
     * **Las fotos NO entran.** Son `File` sin subir: no se pueden serializar, y
     * guardar sus nombres sin el contenido sería prometer algo que al recuperar
     * no está. Se vuelven a adjuntar. */
    const claveBorrador = erpSucursalId ? `ajuste_inv_${erpSucursalId}` : null;
    const { recuperado, descartar } = useBorrador(
        claveBorrador, { opKey, lineas, causa, motivo, pestana, desdeVencidos, proveedor }, { activo: !!opKey },
    );

    // Se repone al elegir la operación, y sólo si el borrador es de ESA misma
    // operación: reponer los renglones de un descarte dentro de una carga
    // mezclaría dos movimientos distintos.
    const repuesto = useRef(false);
    useEffect(() => {
        if (!opKey) { repuesto.current = false; return; }
        if (repuesto.current || !recuperado || recuperado.opKey !== opKey) return;
        repuesto.current = true;
        if (Array.isArray(recuperado.lineas) && recuperado.lineas.length) setLineas(recuperado.lineas);
        if (recuperado.causa) setCausa(recuperado.causa);
        if (recuperado.motivo) setMotivo(recuperado.motivo);
        if (recuperado.pestana) setPestana(recuperado.pestana);
        if (recuperado.desdeVencidos) setDesdeVencidos(true);
        if (recuperado.proveedor?.nit) setProveedor(recuperado.proveedor);
    }, [opKey, recuperado]);

    // ── El buscador, para TODAS las operaciones ───────────────────────────
    // Hasta el 2026-08-07 «Descargar por vencimiento» no tenía buscador: armaba
    // sola la lista de lo que vencía en la sala, con un plazo para acotarla.
    // Se quitó a pedido del usuario — ver la nota de `OPERACIONES`.
    //
    // CARGAR y DESCARGAR no buscan sobre lo mismo, y confundirlos escondía
    // productos: cargar ofrece el catálogo activo —lo que se carga es lo que la
    // sala NO tiene— y descargar sólo lo que hay, porque no se puede sacar lo
    // que no está. Reportado el 2026-08-12: AVAMYS no aparecía para cargar.
    useEffect(() => {
        if (!op) return;
        const q = busqueda.trim();
        if (q.length < 2) { setCandidatos([]); return; }
        let cancelado = false;
        setCargando(true);
        const buscar = esCarga ? buscarEnCatalogo : buscarConExistencia;
        const t = setTimeout(() => {
            buscar({ erpSucursalId, texto: q, vencidos: deVencidos }).then(r => {
                if (cancelado) return;
                setSonParecidos(!!r.aproximado);
                // Un producto por fila: el lote se elige después, y verlo
                // repetido en el buscador confunde.
                const vistos = new Set();
                setCandidatos((r.filas ?? []).filter(f => {
                    if (vistos.has(f.erp_product_id)) return false;
                    vistos.add(f.erp_product_id);
                    return true;
                }));
                setCargando(false);
            });
        }, 300);
        return () => { cancelado = true; clearTimeout(t); };
    }, [busqueda, erpSucursalId, op, esCarga, deVencidos]);

    useEffect(() => {
        const ids = candidatos.map(f => f.erp_product_id);
        if (!ids.length) return;
        let cancelado = false;
        Promise.all([fetchPresentaciones(ids), fetchPerecederos(ids)]).then(([p, per]) => {
            if (cancelado) return;
            if (!p.error)   setPresPorProducto(p.porProducto);
            if (!per.error) setPerecederos(per.perecederos);
        });
        return () => { cancelado = true; };
    }, [candidatos]);

    // ── Abrir una fila en el compositor ───────────────────────────────────
    // Por vencimiento la fila YA es una línea: un lote concreto, con su fecha y
    // con las unidades que vencieron. Por eso entra con todo prellenado —
    // cantidad, lote y vencimiento— y el compositor sólo pide confirmar.
    //
    // Antes se agregaba de un toque, sin pasar por acá: la cantidad propuesta se
    // daba por buena porque «no hay nada que preguntar». Corregido el 2026-08-07
    // a pedido del usuario («aquí no me deja poner la cantidad»): que el número
    // venga del inventario no significa que sea el que se quiere descargar —
    // puede que de las 3 unidades vencidas se descarten 2 y una se devuelva al
    // proveedor. El paso extra es teclear Enter, porque el foco cae en la
    // cantidad y ya trae el total escrito.
    const abrirBorrador = useCallback(async (fila) => {
        const pres = presPorProducto.get(fila.erp_product_id) ?? [];
        const unidad = pres.find(p => p.factor === 1) ?? pres[0];
        setUltimo('');
        setBorrador({
            erp_product_id: fila.erp_product_id,
            descripcion: fila.descripcion,
            tipo:   unidad?.tipo ?? 'UNIDAD',
            factor: unidad?.factor ?? 1,
            cantidad: '',
            // Se completa al llegar los lotes: contarlo sobre `candidatos`
            // sumaba sólo la fila que dejó el buscador (TEGADERM: «7 unidades»
            // con 15 en la sala). Mientras viaja, el compositor no deja enviar.
            unidadesEnSala: esCarga ? null : (unidadesPorProducto.current.get(fila.erp_product_id) ?? null),
            lote: '',
            vence: '',
            loteNuevo: false,
            // Viaja EN la línea y no en un Map aparte: la línea sobrevive a que
            // se limpie la búsqueda, y es la que después se valida al enviar.
            // `undefined` (una fila del inventario, o sea un descargo) queda
            // como `null` — ahí el control de lote lo dicen los lotes.
            regulado: fila.regulado ?? null,
            // Al DESCARGAR (2026-11-13): qué exige el producto y qué le falta a
            // la existencia, para pedir lo de la caja (`cajaQuePide`).
            exige: esCarga ? undefined : null,
            sinLote: 0,
            conVence: null,
            caja: null,
        });
        if (!esCarga) {
            fetchExigenciasDe([fila.erp_product_id]).then(m => {
                const exige = m.get(Number(fila.erp_product_id)) ?? { regulado: false, perecedero: false };
                setBorrador(b => (b && b.erp_product_id === fila.erp_product_id ? { ...b, exige } : b));
            });
        }

        const token = ++pedidoLotes.current;
        const cacheados = lotesPorProducto.get(fila.erp_product_id);
        if (cacheados) {
            const extra = extraPorProducto.current.get(fila.erp_product_id);
            if (extra && !esCarga) setBorrador(b => (b && b.erp_product_id === fila.erp_product_id ? { ...b, ...extra } : b));
            setLotesBorrador(cacheados); return;
        }
        setLotesBorrador(null);
        const { lotes, unidades, sinLote, conVence } = await fetchLotesDeProducto({
            erpProductId: fila.erp_product_id, erpSucursalId, vencidos: deVencidos,
        });
        unidadesPorProducto.current.set(fila.erp_product_id, unidades ?? null);
        extraPorProducto.current.set(fila.erp_product_id, { sinLote: sinLote ?? 0, conVence: conVence ?? null });
        setLotesPorProducto(prev => new Map(prev).set(fila.erp_product_id, lotes));
        if (pedidoLotes.current === token) {
            if (!esCarga) setBorrador(b => (b && b.erp_product_id === fila.erp_product_id
                ? { ...b, unidadesEnSala: unidades ?? null, sinLote: sinLote ?? 0, conVence: conVence ?? null } : b));
            setLotesBorrador(lotes);
        }
    }, [presPorProducto, lotesPorProducto, erpSucursalId, esCarga, deVencidos]);

    const cerrarBorrador = useCallback(() => {
        pedidoLotes.current++;
        setBorrador(null); setLotesBorrador(null);
    }, []);

    // ── El foco cae en el buscador al llegar al paso de armar ─────────────
    // «Que el focus al entrar a alguna sección o modal sean los input, así
    // siempre está listo para escribir». `ModalShell` cubre la APERTURA del
    // modal; esto cubre los pasos de adentro, que él no ve: se llegó eligiendo
    // «Cargar producto» y lo único que sigue es teclear el nombre.
    //
    // Corre también al cerrar el compositor, que es el «y luego el siguiente».
    //
    // Antes la lista de vencidos quedaba fuera —«ahí no hay buscador, hay un
    // plazo»—, pero desde el 2026-08-07 sí lo hay: filtra la lista ya cargada.
    // Así que ahora también recibe el foco.
    useEffect(() => {
        if (!op || borrador || pestana !== 'agregar') return undefined;
        const t = setTimeout(() => buscadorRef.current?.focus(), 80);
        return () => clearTimeout(t);
    }, [op, borrador, pestana]);

    const quitar = useCallback(id => setLineas(prev => prev.filter(l => l.id !== id)), []);
    const editar = useCallback((id, patch) =>
        setLineas(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l))), []);

    const totales = useMemo(() => ({
        lineas: lineas.length,
        unidades: lineas.reduce((s, l) => s + (Number(l.cantidad) || 0), 0),
    }), [lineas]);

    const faltantes = useMemo(() => lineas.map(l => ({
        id: l.id,
        problemas: problemasDeLinea(l, {
            llevaLote: llevaControlDeLote(l, {
                esCarga, lotes: lotesPorProducto.get(l.erp_product_id),
            }),
            esCarga,
            esPerecedero: perecederos.has(l.erp_product_id),
        }),
    })), [lineas, lotesPorProducto, perecederos, esCarga]);

    // ── Lo que le falta al borrador, con la misma vara que al banco ───────
    // Mientras los lotes viajan no se puede juzgar: sin saber si el producto
    // lleva control de lote, «falta lote» sería una afirmación inventada. Por
    // eso el botón espera, en vez de decir que está bien o que está mal.
    const loteRepetido = Boolean(borrador) && lineas.some(l =>
        l.erp_product_id === borrador.erp_product_id
        && String(l.lote).trim() === String(borrador.lote).trim());
    // Si el producto del borrador lleva control de lote. `null` = no se sabe, y
    // se usa tanto para validar como para decidir qué campos se dibujan.
    const loteBorrador = borrador
        ? llevaControlDeLote(borrador, { esCarga, lotes: lotesBorrador })
        : null;
    const opcionesBorrador = useMemo(() => (esCarga || !borrador
        ? (lotesBorrador ?? [])
        : lotesParaDescargar(lotesBorrador, { regulado: borrador.exige?.regulado, sinLote: borrador.sinLote })),
    [esCarga, borrador, lotesBorrador]);

    const faltaBorrador = useMemo(() => {
        if (!borrador || lotesBorrador === null || borrador.exige === null) return ['cargando'];
        return problemasDeLinea(borrador, {
            llevaLote: llevaControlDeLote(borrador, { esCarga, lotes: lotesBorrador }),
            esCarga,
            esPerecedero: perecederos.has(borrador.erp_product_id),
        });
    }, [borrador, lotesBorrador, esCarga, perecederos]);

    const editarBorrador = useCallback(patch => setBorrador(b => (b ? { ...b, ...patch } : b)), []);

    const confirmarBorrador = useCallback(() => {
        if (!borrador || faltaBorrador.length || loteRepetido) return;
        setLineas(prev => [...prev, { id: `l${++contador}`, ...borrador }]);
        setUltimo(borrador.descripcion);
        pedidoLotes.current++;
        setBorrador(null); setLotesBorrador(null);
        // Se limpia la búsqueda y el foco vuelve al buscador: «luego el
        // siguiente si hay» se teclea sin tocar nada más.
        setBusqueda('');
        setTimeout(() => buscadorRef.current?.focus(), 0);
    }, [borrador, faltaBorrador, loteRepetido]);

    // ── El lote elegido no alcanza: proponer el reparto (2026-11-30) ──────
    // Se propone y se confirma con un toque; nunca se reparte solo. Las partes
    // entran como líneas del banco, donde se pueden cambiar o quitar.
    const reparto = useMemo(() => {
        if (esCarga || !borrador || loteRepetido || !faltaBorrador.includes('sin existencia')) return null;
        const yaUsados = lineas.filter(l => l.erp_product_id === borrador.erp_product_id)
            .map(l => `${l.lote}|${l.vence ?? ''}`);
        return repartirEnLotes(borrador, opcionesBorrador, { yaUsados });
    }, [esCarga, borrador, loteRepetido, faltaBorrador, lineas, opcionesBorrador]);

    const repartirBorrador = useCallback(() => {
        if (!borrador || !reparto) return;
        setLineas(prev => [...prev, ...reparto.map(p => ({
            id: `l${++contador}`, ...borrador,
            lote: p.lote, vence: p.vence, cantidad: String(p.cantidad),
            unidadesDelLote: p.unidadesDelLote, loteNuevo: false, otroLote: null,
        }))]);
        setUltimo(borrador.descripcion);
        pedidoLotes.current++;
        setBorrador(null); setLotesBorrador(null);
        setBusqueda('');
        setPestana('banco');
    }, [borrador, reparto]);

    const incompletas = faltantes.filter(f => f.problemas.length > 0);
    // El motivo es obligatorio donde existe; la foto, donde se pide. Y el texto
    // libre pasa a ser obligatorio sólo cuando el motivo es «Otro» —ahí la lista
    // no dijo nada— o cuando no hay lista: en el resto, el motivo ya explica y
    // exigir además un párrafo es lo que hace que la gente escriba "x".
    // La causa la exige la base SIEMPRE (`causaObligatoria`, utils/ajusteInventario).
    const detalleObligatorio = causaObligatoria(opKey, motivo);
    // Una línea puede haber entrado antes de que el conteo la tomara (o al
    // cambiar de sala): no se manda, y se dice cuál.
    const lineasEnConteo = lineas.filter(l => enElConteo.has(l.erp_product_id));
    const puedeEnviar = totales.lineas > 0 && incompletas.length === 0
        && lineasEnConteo.length === 0
        && (!motivos || Boolean(motivo))
        && (!detalleObligatorio || causa.trim().length > 0)
        && (!pideFoto || fotos.length > 0)
        && (!conProveedor || Boolean(proveedor?.nit))
        && Boolean(erpSucursalId && ubicacion);

    const enviar = async () => {
        setError('');
        if (!puedeEnviar) return;
        setEnviando(true);
        try {
            // ── La evidencia va PRIMERO ──────────────────────────────────
            // Si la subida falla, la solicitud no se crea: una descarga por
            // daño sin la foto es exactamente la que no se puede aprobar, y
            // dejarla entrar "para no perder lo escrito" la convierte en una
            // fila que alguien va a tener que rechazar a mano.
            //
            // Se guarda la URL en formato público como identificador —regla 10
            // de CLAUDE.md— aunque el bucket sea privado: la firma expira, así
            // que lo que se persiste no puede ser una URL firmada.
            let evidencia = [];
            if (fotos.length) {
                setSubiendo(true);
                const carpeta = `${branchId ?? 'sin-sala'}/${user?.id ?? 'anon'}`;
                for (const [i, f] of fotos.entries()) {
                    const ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
                    const path = `${carpeta}/${Date.now()}-${i}.${ext}`;
                    const url = await subirArchivo(BUCKET_EVIDENCIA, path, f, { contentType: f.type })
                        .catch((e) => { throw new Error(`No se pudo subir la foto: ${e.message}`); });
                    evidencia.push(url);
                }
                evidencia = evidencia.filter(Boolean);
                setSubiendo(false);
            }

            // La caja que trae otro lote: se corrige el inventario ANTES de
            // crear la solicitud, para que ésta nombre el lote que sale.
            const corr = await corregirLotesDeCaja({ erpSucursalId, lineas, etiqueta: op.label });
            setLineas(corr.lineas);
            if (corr.error) throw new Error(corr.error);

            const target = findTargetEmployee(employees);
            const { error: errIns } = await insertMovimientoInventario(solicitudDeAjuste({
                op, motivo, causa, evidencia, lineas: corr.lineas,
                usuarioId: user?.id, aprobador: target, desdeVencidos: deVencidos, proveedor,
                sala: { branchId, nombre: branchName, erpSucursalId, erpUbicacionId: ubicacion },
            }), { lineas: totales.lineas, fotos: evidencia.length });
            // La bitácora la anota la capa de datos (`<TIPO>_CREATED`, con la
            // metadata de la solicitud). Acá se anotaba además una segunda
            // entrada del mismo hecho con otro nombre.
            if (errIns) throw errIns;

            // El aviso lo crea el trigger junto con la fila. Mandarlo desde acá
            // sería la llamada aparte que este módulo ya perdió una vez.
            // La solicitud ya existe: el borrador se descarta ACÁ y no dentro
            // del `setTimeout`, que es sólo el retardo de la animación — si la
            // pantalla se cerrara en esos 2,8 s, el borrador quedaría vivo y
            // reaparecería ofreciendo armar de nuevo algo ya enviado.
            descartar();
            setListo(true);
            setTimeout(() => { setListo(false); volver(); onHecho?.(); }, 2800);
        } catch (e) {
            setError(String(e?.message ?? '').includes('row-level security')
                ? 'No tienes permiso para crear solicitudes de inventario.'
                : mensajeAmigable(e, 'No se pudo enviar la solicitud.'));
            setSubiendo(false);
            setEnviando(false);
        }
    };

    if (listo) {
        return (
            <div className="flex flex-col items-center justify-center h-full gap-3">
                <CheckCircle2 size={40} className="text-success" strokeWidth={1.5} />
                <div className="text-center">
                    <p className="text-body-lg font-black text-content">Solicitud enviada</p>
                    <p className="text-body-sm text-content-3 mt-1">
                        Le avisamos a un supervisor o administrador. La existencia cambia cuando la aprueben.
                    </p>
                </div>
            </div>
        );
    }

    // El selector de sucursal se queda: quien tiene varias salas puede cambiar
    // a otra y seguir trabajando. Lo que se retira es la lista de operaciones.
    if (enConteo?.en_conteo) return (
        <div className="flex flex-col gap-3 flex-1 min-h-0">
            {selectorSucursal}
            <EmptyState icon={ClipboardList} compact
                title="La sucursal está contando"
                subtitle={`Hay un conteo de inventario abierto en ${enConteo.sala}. Mientras se cuenta no se puede cargar ni descargar producto. Cierra el conteo y vuelve a intentarlo.`} />
        </div>
    );

    if (aVencidos && puedeAVencidos) return (
        <PasarAVencidosBodega key={aVencidos} sentido={aVencidos} branchName={branchName} onVolver={() => setAVencidos(null)} onHecho={onHecho} />
    );

    if (corrigiendoLote && erpSucursalId) return (
        <CorregirLoteSala erpSucursalId={erpSucursalId} branchName={branchName} enConteo={enElConteo}
            onVolver={() => setCorrigiendoLote(false)} onHecho={onHecho} />
    );

    if (!op) return (
        <div className="flex flex-col gap-3 flex-1 min-h-0">
            {selectorSucursal}
            <SelectorOperacion operaciones={opsDeSucursal} onSelect={setOpKey}
                onCorregirLote={erpSucursalId ? () => setCorrigiendoLote(true) : null}
                onAVencidos={puedeAVencidos ? () => setAVencidos('a_vencidos') : null}
                onAlEstante={puedeAVencidos ? () => setAVencidos('al_estante') : null} />
        </div>
    );

    return (
        <div className="flex flex-col gap-3 flex-1 min-h-0 animate-in slide-in-from-right-3 duration-[var(--dur-base)]">
            <EncabezadoModal
                titulo={op.label} subtitulo={branchName}
                icono={op.icon} tono={TONO_DE_OPERACION[op.key] ?? 'neutral'}
                onVolver={volver}
                acciones={totales.lineas > 0 && (
                    <span className="text-body-sm font-black text-content tabular-nums">
                        {totales.lineas} · {totales.unidades}u
                    </span>
                )}
            />

            {enConteo?.conteo_abierto && (
                <p className="shrink-0 flex items-center gap-1 text-micro text-content-3 font-semibold px-1">
                    <ClipboardList size={12} strokeWidth={2.5} />
                    Hay un conteo abierto en la sucursal. Lo que se está contando no se puede agregar.
                </p>
            )}

            {/* ── Dos lugares, no una franja ────────────────────────────────
                Reportado: «¿cómo agrego más? si agrego uno, que se vaya a un
                banco de productos a enviar en la solicitud».

                Y era literal: lo agregado se dibujaba en una tira de 42% de
                alto metida ENTRE el buscador y los resultados, así que a la
                vez tapaba media lista de resultados y no se leía como una
                lista propia. Con dos pestañas, «Agregar» tiene toda la altura
                para buscar y «En la solicitud» toda para revisar, editar y
                quitar. El contador en la pestaña es el que dice que el banco
                existe sin tener que ir a mirarlo. */}
            {/* De dónde sale el descarte: sólo en Bodega, que tiene área de
                vencidos. Se elige antes de agregar productos. */}
            {conAreaDeVencidos && (
                <div className="shrink-0 flex flex-col gap-1">
                    <p className="text-caption font-black text-content-2 uppercase tracking-widest px-1">Sale de</p>
                    <SegmentedControl
                        value={deVencidos ? 'vencidos' : 'existencia'}
                        onChange={cambiarOrigen}
                        options={[
                            { value: 'existencia', label: 'Existencia' },
                            { value: 'vencidos',   label: 'Área de vencidos' },
                        ]}
                    />
                    {lineas.length > 0 && (
                        <p className="text-micro text-content-3 font-semibold px-1">Si cambias de lugar, se vacía la solicitud.</p>
                    )}
                </div>
            )}

            <div className="shrink-0">
                <SegmentedControl
                    value={pestana}
                    onChange={setPestana}
                    options={[
                        { value: 'agregar', label: 'Agregar' },
                        { value: 'banco',   label: `En la solicitud${totales.lineas ? ` · ${totales.lineas}` : ''}` },
                    ]}
                />
            </div>

            {/* Cómo se agregan productos. Con un producto en el compositor el
                buscador se retira: mientras se completa una línea no hay una
                lista debajo que mirar, y dejarlo invita a escribir encima y
                perder lo que se estaba armando. */}
            {pestana === 'agregar' && !borrador && (
              <div className="shrink-0">
                <SearchInput
                    ref={buscadorRef}
                    accentColor="var(--warning)"
                    value={busqueda} onChange={setBusqueda}
                    placeholder="Buscar producto para agregar…"
                    ariaLabel="Buscar producto para agregar"
                />
              </div>
            )}

            {/* Lo último que entró. El contador de la pestaña sube, pero un
                número que cambia no dice CUÁL entró — y en una tanda de diez
                productos parecidos eso es justo lo que hay que poder confirmar
                sin cambiar de pestaña. Se va solo al buscar el siguiente. */}
            {pestana === 'agregar' && !borrador && ultimo && !busqueda && (
                <p className="shrink-0 flex items-center gap-1.5 text-micro font-semibold text-success-text px-1">
                    <CheckCircle2 size={12} strokeWidth={2.5} className="shrink-0" />
                    <span className="truncate">{ultimo} — agregado</span>
                </p>
            )}

            {/* ── El compositor ────────────────────────────────────────────
                La línea se completa ACÁ y entra armada. Ver la nota larga en
                el estado: antes entraba a medio llenar con la existencia de la
                sala como cantidad, y se terminaba en la otra pestaña. */}
            {pestana === 'agregar' && borrador && (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-1 px-1 py-0.5 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                <div data-surface="card" className="p-3 flex flex-col gap-3">
                    <div className="flex items-start gap-2">
                        <Button variant="secondary" size="xs" icon={ArrowLeft} iconOnly
                            onClick={cerrarBorrador} aria-label="Volver a la búsqueda" />
                        <div className="flex-1 min-w-0">
                            <p className="text-body-sm font-black text-content leading-tight">
                                {borrador.descripcion}
                            </p>
                            {borrador.unidadesEnSala != null && (
                                <p className="text-micro text-content-2 font-semibold mt-0.5">
                                    {borrador.unidadesEnSala} {borrador.unidadesEnSala === 1 ? 'unidad' : 'unidades'} en existencia
                                </p>
                            )}
                        </div>
                    </div>

                    <div className="flex flex-wrap items-end gap-2">
                        {/* `autoFocus`: el campo que sigue después de elegir el
                            producto es éste. Y `onKeyDown` con Enter, porque
                            teclear la cantidad y estirar la mano al ratón para
                            confirmarla es lo que hace lenta una tanda de diez. */}
                        <PortalInput
                            autoFocus
                            label="Cantidad" name="borrador-cantidad"
                            type="number" min="1" inputMode="numeric"
                            value={borrador.cantidad}
                            onChange={e => editarBorrador({ cantidad: e.target.value })}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmarBorrador(); } }}
                            placeholder="0"
                            className="w-24"
                        />

                        {(presPorProducto.get(borrador.erp_product_id) ?? []).length > 1 && (
                            <div className="flex-1 min-w-[8rem]">
                                <p className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5">
                                    Presentación
                                </p>
                                <LiquidSelect
                                    nano clearable={false} ariaLabel="Presentación"
                                    value={`${borrador.tipo}|${borrador.factor}`}
                                    onChange={v => {
                                        const [tipo, factor] = String(v).split('|');
                                        editarBorrador({ tipo, factor: Number(factor) });
                                    }}
                                    options={(presPorProducto.get(borrador.erp_product_id) ?? []).map(p => ({
                                        value: `${p.tipo}|${p.factor}`,
                                        label: p.factor > 1 ? `${p.tipo} (${p.factor})` : p.tipo,
                                    }))}
                                />
                            </div>
                        )}
                    </div>

                    {/* Los lotes todavía viajando. Se dice, en vez de dibujar un
                        formulario sin el campo que quizá haga falta. */}
                    {lotesBorrador === null && (
                        <LoadingState variant="inline" label="Buscando los lotes…" className="px-1" />
                    )}

                    {lotesBorrador !== null && opcionesBorrador.length > 0 && (
                        <div>
                            <p className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5">
                                Lote{(esCarga ? loteBorrador !== false : loteBorrador === true)
                                    && <span className="text-danger-text"> *</span>}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                                {/* `clearable={false}`: sin esto `LiquidSelect`
                                    agrega su opción de limpiar, rotulada
                                    «Todos» — y un lote «Todos» no existe. */}
                                <LiquidSelect
                                    nano clearable={false} ariaLabel="Lote"
                                    value={borrador.loteNuevo ? LOTE_NUEVO
                                        : (borrador.lote ? `${borrador.lote}|${borrador.vence ?? ''}` : '')}
                                    onChange={v => {
                                        if (v === LOTE_NUEVO) { editarBorrador({ loteNuevo: true, lote: '', vence: '', otroLote: null, unidadesDelLote: null }); return; }
                                        const [lote, vence] = String(v).split('|');
                                        // Al descargar, el tope es lo que tiene ESE lote.
                                        const elegido = opcionesBorrador.find(x => `${x.lote}|${x.vence ?? ''}` === v);
                                        editarBorrador({ loteNuevo: false, lote, vence, otroLote: null,
                                            unidadesDelLote: esCarga ? null : (elegido?.unidades ?? null) });
                                    }}
                                    options={[
                                        ...opcionesBorrador.map(x => ({
                                            value: `${x.lote}|${x.vence ?? ''}`,
                                            label: rotuloLote(x),
                                        })),
                                        ...(esCarga ? [{ value: LOTE_NUEVO, label: '+ Lote nuevo' }] : []),
                                    ]}
                                    placeholder="Elegir lote…"
                                />

                                {esCarga && borrador.loteNuevo && (
                                    <PortalInput
                                        value={borrador.lote}
                                        onChange={e => editarBorrador({ lote: e.target.value })}
                                        aria-label="Número del lote nuevo"
                                        placeholder="N.º de lote" className="w-32"
                                    />
                                )}

                                {/* El vencimiento solo cuando NO se sabe ya: el
                                    lote elegido lo trae adentro y su etiqueta lo
                                    muestra. Pedirlo otra vez es pedir dos veces
                                    el mismo dato y dejar que los dos difieran. */}
                                {esCarga && borrador.loteNuevo && (
                                    <VenceMesAnio
                                        value={borrador.vence ?? ''}
                                        onChange={vence => editarBorrador({ vence })}
                                    />
                                )}

                                {!borrador.loteNuevo && borrador.vence && (
                                    <span className="text-micro font-semibold text-content-2 px-1">
                                        Vence {fmtFecha(borrador.vence)}
                                    </span>
                                )}
                            </div>
                        </div>
                    )}

                    {/* ── Cargar algo que la sala no tiene ──────────────────
                        Acá no hay lotes que elegir, y hasta el 2026-08-12 eso
                        significaba que NO SE DIBUJABA NINGÚN CAMPO: el producto
                        salía sin lote y el movimiento se rechazaba recién al
                        aprobarlo, cuando ya nadie podía corregirlo. Es el mismo
                        agujero por el que se colaba la solicitud del TYLEX.

                        Ahora se escribe a mano, y quién lo exige lo decide el
                        producto: obligatorio si lleva control de lote, ofrecido
                        si todavía no se sabe, y ausente si no lo lleva —
                        ponerle un número ahí le inventa un lote que no debería
                        existir. */}
                    {esCarga && lotesBorrador?.length === 0 && loteBorrador !== false && (
                        <div className="flex flex-wrap items-end gap-2">
                            <PortalInput
                                label="N.º de lote *" name="borrador-lote-nuevo"
                                value={borrador.lote}
                                onChange={e => editarBorrador({ lote: e.target.value })}
                                placeholder="N.º de lote" className="w-40"
                            />
                            <VenceMesAnio
                                label="Vence *"
                                value={borrador.vence ?? ''}
                                onChange={vence => editarBorrador({ vence })}
                            />
                        </div>
                    )}

                    {/* Perecedero sin control de lote: la fecha no tiene de dónde
                        salir, así que se pide. El número de lote NO — ponerle uno
                        le inventa un lote que no debería existir. */}
                    {esCarga && lotesBorrador?.length === 0 && loteBorrador === false
                        && perecederos.has(borrador.erp_product_id) && (
                        <VenceMesAnio
                            label="Vence"
                            value={borrador.vence ?? ''}
                            onChange={vence => editarBorrador({ vence })}
                        />
                    )}

                    {/* La caja trae un lote que no está (2026-11-30): se copia, y al
                        enviar se corrige el inventario y la solicitud sale con él. */}
                    {puedeTraerOtroLote(borrador, { esCarga, desdeVencidos: deVencidos }) && !borrador.loteNuevo && (
                        borrador.otroLote ? (
                            <div className="flex flex-col gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2">
                                <p className="text-micro font-semibold text-content leading-snug">
                                    Copia el lote y el vencimiento de la caja. Al enviar, esas unidades del lote {borrador.lote} pasan
                                    en tu inventario al lote de la caja.
                                </p>
                                <LoteDeLaCaja
                                    erpProductId={borrador.erp_product_id} producto={borrador.descripcion}
                                    valor={borrador.otroLote} onChange={otroLote => editarBorrador({ otroLote })}
                                    excluir={{ lote: borrador.lote, fecha: borrador.vence }} permitirOtraFecha
                                />
                                <div>
                                    <Button size="sm" variant="ghost" onClick={() => editarBorrador({ otroLote: null })}>
                                        Dejar el lote {borrador.lote}
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <button type="button" onClick={() => editarBorrador({ otroLote: LOTE_DE_CAJA_VACIO })}
                                className="self-start min-h-[var(--tap-min)] text-micro font-bold text-brand-text underline underline-offset-2 active:scale-[0.97]">
                                La caja trae otro lote
                            </button>
                        )
                    )}

                    {/* Lo que no trae lote o fecha lo dice la caja (2026-11-13). */}
                    {cajaQuePide(borrador, { esCarga }) && (
                        <LoteDeLaCaja
                            erpProductId={borrador.erp_product_id} producto={borrador.descripcion}
                            valor={borrador.caja} soloVence={cajaQuePide(borrador, { esCarga }) === 'vence'}
                            onChange={caja => editarBorrador({ caja })}
                        />
                    )}

                    {loteRepetido && (
                        <p className="flex items-center gap-1 text-micro text-warning-text font-semibold px-1">
                            <AlertTriangle size={11} strokeWidth={2.5} />
                            Ese producto ya está en la solicitud con ese lote. Cámbiale la cantidad ahí.
                        </p>
                    )}

                    {!loteRepetido && faltaBorrador.length > 0 && faltaBorrador[0] !== 'cargando' && (
                        <p className="flex items-center gap-1 text-micro text-content-3 font-semibold px-1">
                            <AlertTriangle size={11} strokeWidth={2.5} />
                            Falta {faltaBorrador.join(', ')}
                            {faltaBorrador.includes('sin existencia') && topeDeLinea(borrador) != null
                                && ` · alcanza para ${topeDeLinea(borrador)} ${borrador.tipo}`}
                        </p>
                    )}

                    {reparto && (
                        <Notice variant="info" bloque compact>
                            <span className="block">Ese lote no alcanza. Se puede repartir así:</span>
                            {reparto.map(p => (
                                <span key={`${p.lote}|${p.vence}`} className="block tabular-nums">
                                    {p.cantidad} {borrador.tipo} · {rotuloLote(p)}
                                </span>
                            ))}
                            <Button variant="secondary" size="sm" className="w-full mt-2" onClick={repartirBorrador}>
                                Repartir en otros lotes
                            </Button>
                        </Notice>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                        <Button variant="secondary" size="sm" className="flex-1" onClick={cerrarBorrador}>
                            Cancelar
                        </Button>
                        <Button
                            size="sm" className="flex-1"
                            disabled={faltaBorrador.length > 0 || loteRepetido}
                            onClick={confirmarBorrador}
                        >
                            Agregar a la solicitud
                        </Button>
                    </div>
                </div>
              </div>
            )}

            {/* El banco: lo que ya va en la solicitud */}
            {pestana === 'banco' && (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-1.5 -mx-1 px-1 py-0.5 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                {lineas.length === 0 && (
                    <EmptyState linea icon={op.icon} title="Todavía no agregas ningún producto"
                        action={<Button variant="secondary" size="sm" onClick={() => setPestana('agregar')}>Ir a agregar</Button>} />
                )}
                {lineas.length > 0 && (
                <div className="space-y-1.5">
                    {lineas.map(l => {
                        const pres = presPorProducto.get(l.erp_product_id) ?? [];
                        const lotesReales = lotesPorProducto.get(l.erp_product_id) ?? [];
                        const lotes = esCarga ? lotesReales
                            : lotesParaDescargar(lotesReales, { regulado: l.exige?.regulado, sinLote: l.sinLote });
                        const pideCaja = cajaQuePide(l, { esCarga });
                        // Con lotes a la vista se elige entre ellos; en una carga
                        // sin lotes en la sala, el control de lote lo dice el
                        // producto y el número se escribe. `hayLotes` es lo que
                        // decide QUÉ control se dibuja, `llevaLote` si es
                        // obligatorio: son dos preguntas distintas.
                        const hayLotes = lotes.length > 0;
                        const llevaLote = llevaControlDeLote(l, { esCarga, lotes });
                        const pide = faltantes.find(f => f.id === l.id)?.problemas ?? [];
                        // ── La línea nace CERRADA (2026-08-07) ──────────────
                        // Pedido del usuario: «que solo aparezcan cards
                        // producto, blister, cantidad, y 2 botones». Con los
                        // campos siempre desplegados, una sola línea ocupaba
                        // media pantalla del modal —cantidad, presentación,
                        // lote, vencimiento, cada uno en su control— y una
                        // solicitud de tres productos no entraba de un vistazo.
                        //
                        // Cerrada muestra lo que hace falta para reconocerla;
                        // abierta, los mismos campos de siempre.
                        //
                        // Una línea INCOMPLETA se abre sola: cerrada mostraría
                        // el aviso de lo que le falta y ningún campo donde
                        // arreglarlo, que es un callejón sin salida.
                        const abierta = editandoId === l.id || pide.length > 0;
                        const presLabel = l.factor > 1 ? `${l.tipo} (${l.factor})` : l.tipo;
                        return (
                            // `data-surface="card"` y no las tres clases del
                            // color: la clase copia el tono y deja afuera la
                            // escarcha, la sombra y el lente del filo. En claro
                            // eso deja la tarjeta pegada al fondo.
                            <div key={l.id} data-surface="card" className="px-3 py-2.5">
                                <div className="flex items-start gap-2">
                                    <div className="flex-1 min-w-0">
                                        <p className="text-body-sm font-black text-content truncate">
                                            {l.descripcion}
                                        </p>
                                        {/* El renglón que reemplaza a los campos
                                            mientras está cerrada. Lleva el lote y
                                            el vencimiento porque son lo que
                                            distingue dos líneas del MISMO
                                            producto — sin eso, dos filas iguales
                                            no se pueden diferenciar. */}
                                        {!abierta && (
                                            <p className="text-micro font-semibold text-content-2 mt-0.5 truncate">
                                                {l.cantidad || 0} × {presLabel}
                                                {l.lote && ` · Lote ${l.lote}`}
                                                {l.vence && ` · Vence ${fmtFecha(l.vence)}`}
                                                {l.otroLote?.envio && ` · La caja trae ${l.otroLote.envio.lote}`}
                                            </p>
                                        )}
                                    </div>
                                    {/* Editar y borrar, y nada más. El de editar
                                        pasa a «listo» con la línea abierta: es el
                                        mismo control, y mandar el foco a otro
                                        botón para cerrar sería un salto de más.
                                        Deshabilitado mientras falte un dato —
                                        cerrarla ahí sólo escondería el problema. */}
                                    <Button variant="ghost" size="xs" iconOnly
                                        icon={abierta ? Check : Pencil}
                                        aria-label={abierta ? 'Listo' : 'Editar el producto'}
                                        disabled={abierta && pide.length > 0}
                                        onClick={() => setEditandoId(abierta ? null : l.id)} />
                                    <Button variant="ghost" size="xs" icon={Trash2} iconOnly
                                        aria-label="Quitar producto"
                                        onClick={() => {
                                            if (editandoId === l.id) setEditandoId(null);
                                            quitar(l.id);
                                        }} />
                                </div>

                                {abierta && (
                                <div className="flex flex-wrap items-center gap-2 mt-2">
                                    {/* `min="1"`: mover cero no es mover nada, y una
                                        línea en cero llegaba hasta la validación en
                                        vez de frenarse en el control. El `max` sólo
                                        al descargar — una carga no tiene tope. */}
                                    <PortalInput
                                        type="number" min="1" value={l.cantidad}
                                        max={!esCarga && topeDeLinea(l) != null ? topeDeLinea(l) : undefined}
                                        onChange={e => editar(l.id, { cantidad: e.target.value })}
                                        aria-label="Cantidad"
                                        className="w-20"
                                    />
                                    {pres.length > 1 && (
                                        <LiquidSelect
                                            nano value={`${l.tipo}|${l.factor}`}
                                            onChange={v => {
                                                const [tipo, factor] = String(v).split('|');
                                                editar(l.id, { tipo, factor: Number(factor) });
                                            }}
                                            options={pres.map(p => ({
                                                value: `${p.tipo}|${p.factor}`,
                                                label: p.factor > 1 ? `${p.tipo} (${p.factor})` : p.tipo,
                                            }))}
                                        />
                                    )}

                                    {hayLotes && (
                                        // `clearable={false}`: sin esto `LiquidSelect`
                                        // agrega su opción de limpiar, que se rotula
                                        // «Todos» — y un lote «Todos» no existe. La
                                        // línea mueve UN lote; el «Todos» de un filtro
                                        // no tiene sentido en un campo de dato.
                                        <LiquidSelect
                                            nano clearable={false}
                                            value={l.loteNuevo ? LOTE_NUEVO : `${l.lote}|${l.vence ?? ''}`}
                                            onChange={v => {
                                                if (v === LOTE_NUEVO) { editar(l.id, { loteNuevo: true, lote: '', vence: '', unidadesDelLote: null }); return; }
                                                const [lote, vence] = String(v).split('|');
                                                const elegido = lotes.find(x => `${x.lote}|${x.vence ?? ''}` === v);
                                                editar(l.id, { loteNuevo: false, lote, vence,
                                                    unidadesDelLote: esCarga ? null : (elegido?.unidades ?? null) });
                                            }}
                                            options={[
                                                ...lotes.map(x => ({
                                                    value: `${x.lote}|${x.vence ?? ''}`,
                                                    label: rotuloLote(x),
                                                })),
                                                ...(esCarga ? [{ value: LOTE_NUEVO, label: '+ Lote nuevo' }] : []),
                                            ]}
                                            placeholder="Lote…"
                                        />
                                    )}

                                    {/* El número se escribe cuando es nuevo, y también
                                        cuando la sala no tiene ni un lote de ese
                                        producto: sin este campo, una carga que necesita
                                        lote no tenía dónde ponerlo. */}
                                    {esCarga && (l.loteNuevo || (!hayLotes && llevaLote !== false)) && (
                                        <PortalInput
                                            value={l.lote}
                                            onChange={e => editar(l.id, { lote: e.target.value })}
                                            aria-label="Número de lote"
                                            placeholder={esCarga && llevaLote !== false ? 'N.º de lote *' : 'N.º de lote'}
                                            className="w-32"
                                        />
                                    )}

                                    {/* ── El vencimiento sólo cuando NO se sabe ya ──
                                        Elegir un lote de la lista trae su fecha
                                        adentro —la etiqueta la muestra: «LSVF10697 ·
                                        01/11/27»— y aun así se pedía otra vez en un
                                        campo aparte, que además arrancaba con esa
                                        misma fecha ya escrita. Era pedir dos veces el
                                        mismo dato y dejar abierta la puerta a que los
                                        dos no coincidan.
                                        Queda para lote nuevo (ahí la fecha es dato
                                        nuevo) y para el perecedero sin control de
                                        lote, que no tiene de dónde sacarla. */}
                                    {esCarga && (l.loteNuevo || (!hayLotes
                                        && (llevaLote !== false || perecederos.has(l.erp_product_id)))) && (
                                        <VenceMesAnio
                                            value={l.vence ?? ''}
                                            onChange={vence => editar(l.id, { vence })}
                                        />
                                    )}

                                    {/* El vencimiento que YA vino con el lote: se
                                        muestra, no se edita. */}
                                    {/* `text-content-2` y no `-3`: sobre el vidrio
                                        del modal el token más flojo se pierde
                                        contra lo que pasa por detrás. */}
                                    {!l.loteNuevo && l.vence && (
                                        <span className="text-micro font-semibold text-content-2 px-1">
                                            Vence {fmtFecha(l.vence)}
                                        </span>
                                    )}
                                </div>
                                )}

                                {pideCaja && (
                                    <div className="mt-2">
                                        <LoteDeLaCaja
                                            erpProductId={l.erp_product_id} producto={l.descripcion}
                                            valor={l.caja} soloVence={pideCaja === 'vence'}
                                            onChange={caja => editar(l.id, { caja })}
                                        />
                                    </div>
                                )}

                                {pide.length > 0 && (
                                    <p className="flex items-center gap-1 text-micro text-danger-text font-semibold mt-1.5">
                                        <AlertTriangle size={11} strokeWidth={2.5} />
                                        Falta {pide.join(', ')}
                                        {pide.includes('sin existencia') && topeDeLinea(l) != null && ` · alcanza para ${topeDeLinea(l)} ${l.tipo}`}
                                    </p>
                                )}
                            </div>
                        );
                    })}
                </div>
                )}
              </div>
            )}

            {/* De dónde se agrega */}
            {pestana === 'agregar' && !borrador && (
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-1.5 -mx-1 px-1 py-0.5 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                {cargando && <div className="flex justify-center py-6"><SkeletonText lines={3} className="w-full max-w-md" /></div>}

                {!cargando && candidatos.length === 0 && (
                    <div className="flex flex-col items-center justify-center h-full gap-2 text-content-3 px-4 text-center py-6">
                        <op.icon size={26} strokeWidth={1.5} />
                        <p className="text-body-sm font-semibold">
                            {busqueda.trim().length < 2
                                ? 'Busca el producto que quieres mover'
                                : `Sin coincidencias para "${busqueda}"`}
                        </p>
                    </div>
                )}

                {!cargando && sonParecidos && candidatos.length > 0 && <AvisoParecidos texto={busqueda} />}

                {!cargando && candidatos.map(f => {
                    const dias = diasHasta(f.fecha_vencimiento);
                    // La fila es un PRODUCTO y el lote lo elige el compositor, así
                    // que «ya está» es un aviso y no un freno: dos lotes distintos
                    // del mismo producto son dos líneas legítimas. El freno contra
                    // el duplicado exacto lo pone el compositor, que sí sabe qué
                    // lote se eligió.
                    const yaEsta = lineas.some(l => l.erp_product_id === f.erp_product_id);
                    const bloqueada = enElConteo.has(f.erp_product_id);
                    return (
                        <ListRow
                            key={`${f.erp_product_id}|${f.lote ?? ''}|${f.fecha_vencimiento ?? ''}`}
                            onClick={() => {
                                if (bloqueada) return;
                                abrirBorrador(f);
                            }}
                            leading={<Plus size={14} className={bloqueada ? 'text-content-3' : 'text-brand-text'} strokeWidth={2.5} />}
                            className={`border-divider bg-surface-card ${bloqueada ? 'opacity-50' : 'hover:border-brand/40'}`}
                            title={f.descripcion}
                            trailing={<span className="text-caption font-black text-content-3">{f.cantidad}</span>}
                        >
                            <span className="block text-micro text-content-3 truncate">
                                {[
                                    f.lote && f.lote !== 'GENERICO' ? `Lote ${f.lote}` : null,
                                    f.fecha_vencimiento ? `Vence ${fmtFecha(f.fecha_vencimiento)}` : null,
                                    dias !== null && dias < 0 ? `hace ${Math.abs(dias)} días` : null,
                                    // El catálogo ofrece productos que la sala no tiene,
                                    // así que el 0 de la derecha necesita decir de qué
                                    // es: sin esto se lee como un dato faltante.
                                    esCarga && f.cantidad === 0 ? 'sin existencia' : null,
                                    bloqueada ? 'se está contando' : null,
                                    yaEsta ? 'ya agregado' : null,
                                ].filter(Boolean).join(' · ')}
                            </span>
                        </ListRow>
                    );
                })}
            </div>
            )}

            {/* El aviso de lo incompleto vive FUERA del bloque de abajo: es lo
                único de acá que sirve mientras se agrega, porque lleva a la
                pestaña donde se arregla. */}
            {totales.lineas > 0 && incompletas.length > 0 && pestana !== 'banco' && (
                <button type="button" onClick={() => setPestana('banco')}
                    className="shrink-0 flex items-center gap-1 text-micro text-danger-text font-semibold px-1 text-left">
                    <AlertTriangle size={12} strokeWidth={2.5} />
                    {incompletas.length} {incompletas.length === 1 ? 'producto sin completar' : 'productos sin completar'}
                    {' · toca para verlos'}
                </button>
            )}

            {/* ── La causa, la foto y el envío: SÓLO en «En la solicitud» ──────
                Reportado el 2026-08-07: «no tiene sentido que esté el cuadro de
                comentario y el de enviar solicitud si no estoy en la solicitud».
                Y es cierto — mientras se busca el siguiente producto, el motivo
                de la solicitud entera y el botón de mandarla no son parte de lo
                que se está haciendo: ocupan media pantalla y compiten con la
                lista de resultados, que es lo que se vino a mirar.

                La vuelta atrás no se pierde con el pie: la flecha del encabezado
                hace lo mismo y está siempre. */}
            {pestana === 'banco' && totales.lineas > 0 && (
                <div className="shrink-0 flex flex-col gap-2 pt-2 border-t border-divider">
                    {incompletas.length > 0 && (
                        <p className="flex items-center gap-1 text-micro text-danger-text font-semibold px-1">
                            <AlertTriangle size={12} strokeWidth={2.5} />
                            {incompletas.length} {incompletas.length === 1 ? 'producto sin completar' : 'productos sin completar'}
                        </p>
                    )}
                    {lineasEnConteo.length > 0 && (
                        <p className="flex items-center gap-1 text-micro text-danger-text font-semibold px-1">
                            <AlertTriangle size={12} strokeWidth={2.5} />
                            {lineasEnConteo.length === 1
                                ? `${lineasEnConteo[0].descripcion} se está contando. Quítalo para enviar.`
                                : `${lineasEnConteo.length} productos se están contando. Quítalos para enviar.`}
                        </p>
                    )}

                    {/* ── El motivo ─────────────────────────────────────────
                        «Descargar por descarte» y «Descargar por consumo
                        interno» no dicen nada por sí solos: lo que hay que
                        poder contar después es por qué. Ver `MOTIVOS`. */}
                    {conProveedor && (
                        <LiquidSelect
                            nano clearable={false}
                            value={proveedor?.nit ?? ''}
                            onChange={v => setProveedor(proveedores.find(p => p.nit === v) ?? null)}
                            options={proveedores.map(p => ({ value: p.nit, label: p.nombre }))}
                            placeholder="¿A qué proveedor se entrega?…"
                        />
                    )}
                    {motivos && (
                        <LiquidSelect
                            nano clearable={false}
                            value={motivo} onChange={v => setMotivo(v ?? '')}
                            options={motivos}
                            placeholder={opKey === 'CONSUMO INTERNO' ? '¿Para qué se usó?…' : '¿Por qué se descarta?…'}
                        />
                    )}

                    <PortalTextarea
                        value={causa}
                        onChange={e => setCausa(e.target.value)}
                        rows={2}
                        placeholder={detalleObligatorio
                            ? 'Explica la razón'
                            : 'Detalle (opcional)'}
                    />

                    {/* ── La foto del daño ──────────────────────────────────
                        Quien aprueba una descarga por daño está en otra sala:
                        sin ver el producto, «producto roto» es una afirmación
                        que no puede comprobar. Sólo acá — un descuadre no se
                        fotografía, y pedirla ahí sería un trámite vacío. */}
                    {pideFoto && (
                        // ── Se ve como lo que es: la evidencia (2026-08-07) ──
                        // Antes era un cuadradito de 56px con el rótulo «Foto» y
                        // una advertencia gris debajo. Con eso, lo único
                        // obligatorio de la pantalla parecía un accesorio — y
                        // encima las miniaturas quedaban tan chicas que no se
                        // distinguía qué se había fotografiado.
                        //
                        // Ahora dice cuántas van, la zona de agregar es del
                        // tamaño de una foto (80px) y las miniaturas se pueden
                        // reconocer. El aviso de que falta se pinta en `warning`,
                        // que es lo que es: falta algo para poder enviar.
                        <div className="flex flex-col gap-2">
                            <div className="flex items-baseline gap-2 px-1">
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">
                                    {textoFoto.titulo}
                                </p>
                                <span className="text-micro text-content-3 font-semibold">
                                    {fotos.length} de {MAX_FOTOS}
                                </span>
                            </div>

                            {/* La tira canónica. Antes estaba escrita acá —igual,
                                letra por letra, que en `DevolverModal`— con un solo
                                azulejo cuyo `capture` no abría la cámara: ver
                                `FotosDeEvidencia` y `capturaDeFoto.js`. */}
                            <FotosDeEvidencia
                                fotos={fotos} onCambio={setFotos}
                                max={MAX_FOTOS} maxMB={10}
                                resaltar onError={setError} alt={textoFoto.alt}
                            />

                            {fotos.length === 0 && (
                                <p className="text-micro text-warning-text font-semibold px-1 leading-snug">
                                    {textoFoto.falta}
                                </p>
                            )}
                        </div>
                    )}

                    {error && <Notice variant="danger">{error}</Notice>}
                </div>
            )}

            {/* El envío va al PIE canónico del modal. Adentro del cuerpo quedaba
                al final de una lista que puede tener decenas de líneas: había que
                scrollear hasta abajo para enviar lo que ya estaba armado. */}
            {pestana === 'banco' && totales.lineas > 0 && (
                <PieModal>
                    <Button variant="secondary" onClick={volver}>Volver</Button>
                    <Button loading={enviando} disabled={!puedeEnviar} onClick={enviar}>
                        {/* La subida de la foto es el tramo largo y va primero:
                            decirlo evita que se lea como que se colgó. */}
                        {subiendo ? 'Subiendo la foto...'
                            : enviando ? 'Enviando...'
                            : (esCarga ? 'Enviar solicitud de carga' : 'Enviar solicitud de descarga')}
                    </Button>
                </PieModal>
            )}
        </div>
    );
}


/* La BALDOSA se mudó a `baldosas/BaldosaInventario.jsx` el 2026-08-15, por el
 * mismo motivo que sus dos hermanas: mientras vivía acá, importarla arrastraba
 * este archivo entero —formulario incluido— a lo que el Inicio descarga al
 * entrar. Ahora se lo trae con `lazy()` al abrirse.
 *
 * Lo que queda acá es `FormularioAjuste`, que abren la baldosa y «Nueva
 * solicitud» de Solicitudes — las dos por `import()`.
 */
